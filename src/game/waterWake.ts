import * as THREE from 'three';

export interface WaterWakeUniforms {
  uWakeMap: { value: THREE.DataTexture };
  uWakeOrigin: { value: THREE.Vector2 };
  uWakeSize: { value: THREE.Vector2 };
  uWakeTexel: { value: THREE.Vector2 };
}

/**
 * Lightweight 128x128 real-time GPU wave/wake/foam field covering the Vale Verde river.
 * R = hull/tire depression trough, G = raised expanding V-wake crest,
 * B = churning white foam ribbon, A = crisp entry/splash ring energy.
 * Automatically sleeps (zero CPU/GPU work) when the car is on land and ripples fade out.
 */
export class WaterWakeField {
  public readonly size = 128;
  public readonly texture: THREE.DataTexture;
  public readonly uniforms: WaterWakeUniforms;

  private readonly data: Uint8Array;
  private readonly waveA: Float32Array; // current wave height (0..1)
  private readonly waveB: Float32Array; // temp/diffusion buffer
  private readonly trough: Float32Array;
  private readonly foam: Float32Array;
  private readonly splash: Float32Array;

  private originX = 0;
  private originZ = 0;
  private worldW = 160;
  private worldH = 196;
  private activeEnergy = 0;
  private dirty = false;
  private stepAccum = 0;

  constructor(centerX: number, centerZ: number, radiusX: number, radiusZ: number) {
    this.worldW = radiusX * 2.15;
    this.worldH = radiusZ * 2.15;
    this.originX = centerX - this.worldW * 0.5;
    this.originZ = centerZ - this.worldH * 0.5;

    const count = this.size * this.size;
    this.data = new Uint8Array(count * 4);
    this.waveA = new Float32Array(count);
    this.waveB = new Float32Array(count);
    this.trough = new Float32Array(count);
    this.foam = new Float32Array(count);
    this.splash = new Float32Array(count);

    this.texture = new THREE.DataTexture(this.data, this.size, this.size, THREE.RGBAFormat);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;

    this.uniforms = {
      uWakeMap: { value: this.texture },
      uWakeOrigin: { value: new THREE.Vector2(this.originX, this.originZ) },
      uWakeSize: { value: new THREE.Vector2(this.worldW, this.worldH) },
      uWakeTexel: { value: new THREE.Vector2(1 / this.size, 1 / this.size) },
    };
  }

  public reconfigure(centerX: number, centerZ: number, radiusX: number, radiusZ: number): void {
    this.worldW = radiusX * 2.15;
    this.worldH = radiusZ * 2.15;
    this.originX = centerX - this.worldW * 0.5;
    this.originZ = centerZ - this.worldH * 0.5;
    this.uniforms.uWakeOrigin.value.set(this.originX, this.originZ);
    this.uniforms.uWakeSize.value.set(this.worldW, this.worldH);
    this.clear();
  }

  public clear(): void {
    this.waveA.fill(0);
    this.waveB.fill(0);
    this.trough.fill(0);
    this.foam.fill(0);
    this.splash.fill(0);
    this.data.fill(0);
    this.activeEnergy = 0;
    this.dirty = false;
    this.texture.needsUpdate = true;
  }

  private stampDisc(
    wx: number,
    wz: number,
    radiusM: number,
    troughAmt: number,
    crestAmt: number,
    foamAmt: number,
    splashAmt: number
  ): void {
    const s = this.size;
    const fx = ((wx - this.originX) / this.worldW) * s;
    const fz = ((wz - this.originZ) / this.worldH) * s;
    const rx = (radiusM / this.worldW) * s;
    const rz = (radiusM / this.worldH) * s;
    const rad = Math.max(1.5, Math.max(rx, rz));

    const minX = Math.max(1, Math.floor(fx - rad));
    const maxX = Math.min(s - 2, Math.ceil(fx + rad));
    const minZ = Math.max(1, Math.floor(fz - rad));
    const maxZ = Math.min(s - 2, Math.ceil(fz + rad));
    if (minX > maxX || minZ > maxZ) return;

    const invRad = 1 / rad;
    for (let iz = minZ; iz <= maxZ; iz++) {
      const dz = iz - fz;
      for (let ix = minX; ix <= maxX; ix++) {
        const dx = ix - fx;
        const d = Math.hypot(dx, dz) * invRad;
        if (d >= 1) continue;
        const fall = 1 - d * d;
        const idx = iz * s + ix;
        if (troughAmt > 0) this.trough[idx] = Math.min(1, this.trough[idx] + troughAmt * fall);
        if (crestAmt > 0) this.waveA[idx] = Math.min(1, this.waveA[idx] + crestAmt * fall);
        if (foamAmt > 0) this.foam[idx] = Math.min(1, this.foam[idx] + foamAmt * fall);
        if (splashAmt > 0) this.splash[idx] = Math.min(1, this.splash[idx] + splashAmt * fall);
      }
    }
    this.activeEnergy = Math.max(this.activeEnergy, 1.0);
    this.dirty = true;
  }

  /** Stamp dynamic car hull trough, V-wake crest wings, wheel foam trails, and entry splash */
  public stampCarWake(
    carX: number,
    carZ: number,
    heading: number,
    speed: number,
    isDrifting: boolean,
    isEntryBurst: boolean
  ): void {
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    const rightX = -cosH;
    const rightZ = sinH;
    const speedNorm = Math.min(1.5, Math.max(0.18, speed / 22));

    // Car hull depression trough under bumper & center
    this.stampDisc(
      carX + sinH * 0.9,
      carZ + cosH * 0.9,
      2.6,
      0.58 * speedNorm,
      0,
      0.24 * speedNorm,
      isEntryBurst ? 0.95 : 0.25 * speedNorm
    );

    // Expanding V-wake raised crests flanking the bow (pushes real 3D waves outward!)
    const wingSide = 2.65 + (isDrifting ? 0.55 : 0);
    for (const side of [-1, 1]) {
      const wx = carX + rightX * side * wingSide - sinH * 0.4;
      const wz = carZ + rightZ * side * wingSide - cosH * 0.4;
      this.stampDisc(wx, wz, 2.8, 0, 0.52 * speedNorm, 0.34 * speedNorm, isEntryBurst ? 0.72 : 0.30 * speedNorm);
    }

    // Dual churning white foam tire tracks behind the rear wheels
    for (const side of [-1.05, 1.05]) {
      const rx = carX + rightX * side - sinH * 1.45;
      const rz = carZ + rightZ * side - cosH * 1.45;
      this.stampDisc(rx, rz, isDrifting ? 2.15 : 1.75, 0.28 * speedNorm, 0.22 * speedNorm, (isDrifting ? 0.72 : 0.54) * speedNorm, 0.18 * speedNorm);
    }

    // Entry burst ring
    if (isEntryBurst) {
      this.stampDisc(carX, carZ, 5.2, 0.45, 0.85, 0.72, 1.0);
    }
  }

  /** Spread wake waves outward & fade foam smoothly (throttled ~30Hz for ultra-low CPU cost) */
  public step(dt: number): void {
    if (this.activeEnergy <= 0.004 && !this.dirty) return;
    this.stepAccum += dt;
    if (this.stepAccum < 0.032) return;
    const sdt = Math.min(0.08, this.stepAccum);
    this.stepAccum = 0;

    const s = this.size;
    const diffRate = Math.min(0.45, sdt * 5.2);
    const waveDecay = Math.exp(-sdt * 0.92);
    const troughDecay = Math.exp(-sdt * 2.1);
    const foamDecay = Math.exp(-sdt * 0.48);
    const splashDecay = Math.exp(-sdt * 1.65);

    let maxE = 0;
    const wa = this.waveA;
    const wb = this.waveB;
    const tr = this.trough;
    const fm = this.foam;
    const sp = this.splash;
    const d = this.data;

    // Diffuse raised wave crests outward into neighboring river texels
    for (let z = 1; z < s - 1; z++) {
      const row = z * s;
      for (let x = 1; x < s - 1; x++) {
        const i = row + x;
        const avg = (wa[i - 1] + wa[i + 1] + wa[i - s] + wa[i + s]) * 0.25;
        const nw = (wa[i] * (1 - diffRate) + avg * diffRate) * waveDecay;
        wb[i] = nw < 0.002 ? 0 : nw;
      }
    }

    // Copy diffused waves back, decay trough/foam/splash & pack into RGBA Uint8 DataTexture
    for (let i = 0; i < s * s; i++) {
      const wv = wb[i];
      wa[i] = wv;
      const tv = tr[i] * troughDecay;
      tr[i] = tv < 0.002 ? 0 : tv;
      const fv = fm[i] * foamDecay;
      fm[i] = fv < 0.002 ? 0 : fv;
      const sv = sp[i] * splashDecay;
      sp[i] = sv < 0.002 ? 0 : sv;

      const e = wv + tv + fv + sv;
      if (e > maxE) maxE = e;

      const p = i * 4;
      d[p] = Math.min(255, (tr[i] * 255) | 0);
      d[p + 1] = Math.min(255, (wv * 255) | 0);
      d[p + 2] = Math.min(255, (fm[i] * 255) | 0);
      d[p + 3] = Math.min(255, (sp[i] * 255) | 0);
    }

    this.activeEnergy = maxE;
    this.dirty = false;
    this.texture.needsUpdate = true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
