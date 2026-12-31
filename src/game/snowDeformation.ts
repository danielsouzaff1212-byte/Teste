import * as THREE from 'three';

export interface SnowDeformUniforms {
  uSnowDeformMap: { value: THREE.DataTexture };
  uSnowDeformOrigin: { value: THREE.Vector2 };
  uSnowDeformSize: { value: number };
  uSnowTexelWorld: { value: number };
}

/**
 * World-snapped rolling RGBA snow deformation field centered around the player car.
 *
 * Channel layout (0..255):
 *   R = carved trench depression depth (center of tire groove, incl. tread ripple)
 *   G = displaced snow berm height (raised walls pushed outward beside the tire)
 *   B = snow compaction / cool-blue AO / roughness shift
 *   A = ice scratch intensity (used on frozen lake & ice road stretches)
 *
 * Shifts strictly in whole-texel increments so existing ruts never shimmer or swim
 * when the car moves across the map. Zero allocations inside the frame loop.
 */
export class SnowDeformationField {
  public readonly res: number;
  public readonly worldSize: number;
  public readonly texelWorld: number;
  public readonly texture: THREE.DataTexture;
  public readonly uniforms: SnowDeformUniforms;

  private readonly data: Uint8Array;
  private readonly scratch: Uint8Array;
  private originCellX = 0;
  private originCellZ = 0;
  private originX = 0;
  private originZ = 0;
  private dirty = false;
  private refillRow = 0;
  private refillAccum = 0;

  constructor(isMobile: boolean) {
    // 256x256 over 48m = 18.75cm/texel on desktop; 192x192 over 44m = 22.9cm/texel on mobile
    this.res = isMobile ? 192 : 256;
    this.worldSize = isMobile ? 44 : 48;
    this.texelWorld = this.worldSize / this.res;

    const byteCount = this.res * this.res * 4;
    this.data = new Uint8Array(byteCount);
    this.scratch = new Uint8Array(byteCount);

    this.texture = new THREE.DataTexture(
      this.data,
      this.res,
      this.res,
      THREE.RGBAFormat,
      THREE.UnsignedByteType
    );
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;

    this.uniforms = {
      uSnowDeformMap: { value: this.texture },
      uSnowDeformOrigin: { value: new THREE.Vector2(0, 0) },
      uSnowDeformSize: { value: this.worldSize },
      uSnowTexelWorld: { value: this.texelWorld },
    };
  }

  public getOriginX(): number {
    return this.originX;
  }

  public getOriginZ(): number {
    return this.originZ;
  }

  public clear(centerX = 0, centerZ = 0): void {
    this.data.fill(0);
    const half = this.res >> 1;
    this.originCellX = Math.floor(centerX / this.texelWorld) - half;
    this.originCellZ = Math.floor(centerZ / this.texelWorld) - half;
    this.originX = this.originCellX * this.texelWorld;
    this.originZ = this.originCellZ * this.texelWorld;
    this.uniforms.uSnowDeformOrigin.value.set(this.originX, this.originZ);
    this.dirty = true;
    this.flush();
  }

  /**
   * Keeps the rolling deformation window centered on the car, shifting existing
   * texels by exact integer cell deltas so trails stay locked to world space.
   */
  public recenter(carX: number, carZ: number): void {
    const half = this.res >> 1;
    const targetCellX = Math.floor(carX / this.texelWorld) - half;
    const targetCellZ = Math.floor(carZ / this.texelWorld) - half;
    const dx = targetCellX - this.originCellX;
    const dz = targetCellZ - this.originCellZ;
    if (dx === 0 && dz === 0) return;

    const res = this.res;
    if (Math.abs(dx) >= res || Math.abs(dz) >= res) {
      this.clear(carX, carZ);
      return;
    }

    const rowBytes = res * 4;
    this.scratch.fill(0);

    const srcYStart = Math.max(0, dz);
    const srcYEnd = Math.min(res, res + dz);
    const srcXStart = Math.max(0, dx);
    const srcXEnd = Math.min(res, res + dx);
    const copyBytes = (srcXEnd - srcXStart) * 4;

    if (copyBytes > 0) {
      for (let sy = srcYStart; sy < srcYEnd; sy++) {
        const dy = sy - dz;
        const srcOff = sy * rowBytes + srcXStart * 4;
        const dstOff = dy * rowBytes + (srcXStart - dx) * 4;
        this.scratch.set(this.data.subarray(srcOff, srcOff + copyBytes), dstOff);
      }
    }

    this.data.set(this.scratch);
    this.originCellX = targetCellX;
    this.originCellZ = targetCellZ;
    this.originX = this.originCellX * this.texelWorld;
    this.originZ = this.originCellZ * this.texelWorld;
    this.uniforms.uSnowDeformOrigin.value.set(this.originX, this.originZ);
    this.dirty = true;
  }

  /**
   * Stamps a continuous interpolated tire rut segment between (x0, z0) and (x1, z1).
   * Depresses the groove center (R), raises outward snow berms (G), and imprints
   * subtle chevron tread/compaction AO (B) — or light stud scratches on ice (A).
   */
  public stampSegment(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    halfWidth: number,
    depth: number,
    bermStrength: number,
    isIce: boolean,
    phaseBase: number
  ): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.015 || dist > 6.5) return;

    const invDist = 1 / dist;
    const dirX = dx * invDist;
    const dirZ = dz * invDist;
    const rightX = -dirZ;
    const rightZ = dirX;

    const stepSize = this.texelWorld * 0.52;
    const steps = Math.max(1, Math.min(36, Math.ceil(dist / stepSize)));
    const outerRadius = halfWidth * 2.15;
    const res = this.res;
    const invTexel = 1 / this.texelWorld;
    const data = this.data;

    const minPad = outerRadius + this.texelWorld;

    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const cx = x0 + dx * f;
      const cz = z0 + dz * f;
      const phase = phaseBase + dist * f;

      const fx0 = Math.max(0, Math.floor((cx - minPad - this.originX) * invTexel));
      const fx1 = Math.min(res - 1, Math.ceil((cx + minPad - this.originX) * invTexel));
      const fz0 = Math.max(0, Math.floor((cz - minPad - this.originZ) * invTexel));
      const fz1 = Math.min(res - 1, Math.ceil((cz + minPad - this.originZ) * invTexel));

      for (let tz = fz0; tz <= fz1; tz++) {
        const wz = this.originZ + (tz + 0.5) * this.texelWorld;
        const oz = wz - cz;
        const rowBase = tz * res;

        for (let tx = fx0; tx <= fx1; tx++) {
          const wx = this.originX + (tx + 0.5) * this.texelWorld;
          const ox = wx - cx;

          // Local coordinates relative to tire stamp
          const along = ox * dirX + oz * dirZ;
          if (Math.abs(along) > this.texelWorld * 0.95) continue;

          const across = ox * rightX + oz * rightZ;
          const u = Math.abs(across) / Math.max(0.12, halfWidth);
          if (u > 2.15) continue;

          const idx = (rowBase + tx) * 4;

          if (isIce) {
            // Subtle crisp stud scratch on frozen lake/ice (zero snow sink!)
            if (u < 1.05) {
              const scratchProfile = Math.cos(u * 1.45);
              const twin = 0.72 + 0.28 * Math.cos(across * 22.0);
              const val = Math.min(255, Math.round(scratchProfile * twin * depth * 220));
              if (val > data[idx + 3]) data[idx + 3] = val;
            }
            continue;
          }

          // Chevron winter tire tread ripple inside the groove
          const chevronWave = Math.sin((phase - Math.abs(across) * 1.65) * 12.5);
          const treadFactor = 0.80 + 0.20 * (chevronWave > 0 ? 1.0 : 0.35);

          if (u < 0.88) {
            // Inside tire track: depress R strongly, pack/darken B, crush old berm G!
            const t = u / 0.88;
            const uProfile = Math.pow(Math.max(0, 1.0 - t * t), 0.72);
            const targetDepth = Math.min(255, Math.round(uProfile * depth * (0.90 + 0.10 * treadFactor) * 255));
            const targetAO = Math.min(255, Math.round(uProfile * depth * treadFactor * 255));

            if (targetDepth > data[idx]) data[idx] = targetDepth;
            if (targetAO > data[idx + 2]) data[idx + 2] = targetAO;

            // Crossing over a previous snow ridge flattens it inside the new tire groove
            const crushed = Math.round(data[idx + 1] * Math.max(0, 1.0 - uProfile * 0.92));
            if (crushed < data[idx + 1]) data[idx + 1] = crushed;
          } else {
            // Outside tire edge (0.88..2.15): push displaced snow upward into a raised 3D berm!
            const distFromPeak = (u - 1.24) / 0.42;
            const bermBell = Math.exp(-distFromPeak * distFromPeak);
            const targetBerm = Math.min(255, Math.round(bermBell * bermStrength * 255));
            // Do not pile a berm into an existing deeper center groove
            const dampByOldGroove = 1.0 - Math.min(0.85, data[idx] / 255);
            const nextBerm = Math.round(Math.max(data[idx + 1], targetBerm * dampByOldGroove));
            if (nextBerm > data[idx + 1]) data[idx + 1] = nextBerm;
          }
        }
      }
    }

    this.dirty = true;
  }

  /**
   * Subtle progressive snowfall refill across a rolling slice of rows (ultra cheap).
   */
  public tickSnowRefill(dt: number, snowfallIntensity: number): void {
    if (snowfallIntensity <= 0.15) return;
    this.refillAccum += dt * snowfallIntensity;
    if (this.refillAccum < 0.35) return;
    this.refillAccum = 0;

    const res = this.res;
    const rowsPerPass = 6;
    const data = this.data;
    let touched = false;
    for (let r = 0; r < rowsPerPass; r++) {
      const y = (this.refillRow + r) % res;
      const base = y * res * 4;
      for (let x = 0; x < res; x++) {
        const i = base + x * 4;
        if (data[i] > 0) {
          data[i] = data[i] > 1 ? data[i] - 1 : 0;
          touched = true;
        }
        if (data[i + 1] > 0) {
          data[i + 1] = data[i + 1] > 1 ? data[i + 1] - 1 : 0;
          touched = true;
        }
        if (data[i + 2] > 0) {
          data[i + 2] = data[i + 2] > 1 ? data[i + 2] - 1 : 0;
          touched = true;
        }
      }
    }
    this.refillRow = (this.refillRow + rowsPerPass) % res;
    if (touched) this.dirty = true;
  }

  public flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.texture.needsUpdate = true;
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
