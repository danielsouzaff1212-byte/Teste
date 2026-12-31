import * as THREE from 'three';
import { tileableFbm, clamp, smoothstep } from './noise';
import type { LiveryPattern, TimeOfDay } from './types';

export interface PbrTextureSet {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  aoMap: THREE.DataTexture;
}

/**
 * Convert a tileable grayscale heightfield [0..1] into a tangent-space Normal DataTexture
 * using a Sobel filter (OpenGL +Y convention).
 */
function heightfieldToNormalTexture(
  height: Float32Array,
  size: number,
  strength: number
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;

      const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates procedural snow terrain PBR set (albedo + Sobel normal + roughness + cavity AO).
 */
export function createSnowTerrainTextures(maxAnisotropy: number, size = 256): PbrTextureSet {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Wind-swept snow ripples (sastrugi) stretched slightly on X
      const drift = tileableFbm(u * 2, v, 6, 4, 0.55);
      const grain = tileableFbm(u, v, 20, 3, 0.5);
      const sparkle = tileableFbm(u, v, 48, 2, 0.6);
      const h = clamp(drift * 0.72 + grain * 0.24 + (sparkle > 0.72 ? 0.08 : 0), 0, 1);
      height[y * size + x] = h;

      // Subtle cool-blue tint in snow troughs, warm crisp white on crests
      const r = Math.round(clamp(205 + h * 46, 0, 255));
      const g = Math.round(clamp(218 + h * 35, 0, 255));
      const b = Math.round(clamp(235 + h * 20, 0, 255));
      const idx = (y * size + x) * 4;
      colorData[idx] = r;
      colorData[idx + 1] = g;
      colorData[idx + 2] = b;
      colorData[idx + 3] = 255;

      // Roughness: matte powdery snow (0.82-0.96) with crisp ice-crystal sparkle flecks (0.28)
      let rough = 0.78 + (1 - drift) * 0.17;
      if (sparkle > 0.74) rough = 0.22 + (1 - sparkle) * 0.8;
      const rv = Math.round(clamp(rough, 0.15, 0.98) * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      // Cavity AO in troughs
      const ao = clamp(0.68 + h * 0.32, 0, 1);
      const aov = Math.round(ao * 255);
      aoData[idx] = aov;
      aoData[idx + 1] = aov;
      aoData[idx + 2] = aov;
      aoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const aoMap = new THREE.DataTexture(aoData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 3.2);

  [map, roughnessMap, aoMap, normalMap].forEach((tex) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  aoMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Generates packed rally snow-road PBR set with realistic tire ruts, slush edges,
 * glossy ice tracks, normal map, roughness map, and ambient occlusion.
 * U = across road (0..1), V = along road.
 */
export function createSnowRoadTextures(maxAnisotropy: number, size = 256): PbrTextureSet {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Tire rut channels centered around u = 0.28, 0.42 and 0.58, 0.72
      const rut1 = Math.exp(-Math.pow((u - 0.30) / 0.085, 2));
      const rut2 = Math.exp(-Math.pow((u - 0.70) / 0.085, 2));
      const subRut1 = Math.exp(-Math.pow((u - 0.22) / 0.045, 2)) * 0.5;
      const subRut2 = Math.exp(-Math.pow((u - 0.78) / 0.045, 2)) * 0.5;
      const rutMask = clamp(rut1 + rut2 + subRut1 + subRut2, 0, 1);

      // Edge snow banks rising slightly at u -> 0 and u -> 1
      const edgeMask = smoothstep(0.06, 0.0, u) + smoothstep(0.94, 1.0, u);
      const centerRidge = Math.exp(-Math.pow((u - 0.5) / 0.14, 2));

      const fbm = tileableFbm(u, v, 8, 4, 0.5);
      const micro = tileableFbm(u, v, 24, 3, 0.55);
      const treadMark = Math.sin(v * Math.PI * 32 + fbm * 2.5) * 0.5 + 0.5;
      const gravelNoise = tileableFbm(u, v, 36, 2, 0.5);

      const h = clamp(
        0.58 - rutMask * 0.34 + centerRidge * 0.12 + edgeMask * 0.28 +
        (fbm - 0.5) * 0.22 + (micro - 0.5) * 0.1 + rutMask * (treadMark - 0.5) * 0.08,
        0,
        1
      );
      height[y * size + x] = h;

      // Packed grey-blue icy snow inside ruts, dusty gravel hint, bright snow on shoulders
      const grime = rutMask * (0.28 + gravelNoise * 0.16);
      const r = Math.round(clamp(228 - grime * 98 + edgeMask * 24 - (1 - fbm) * 14, 90, 255));
      const g = Math.round(clamp(236 - grime * 88 + edgeMask * 16 - (1 - fbm) * 10, 100, 255));
      const b = Math.round(clamp(245 - grime * 66 + edgeMask * 8 - (1 - fbm) * 4, 118, 255));

      const idx = (y * size + x) * 4;
      colorData[idx] = r;
      colorData[idx + 1] = g;
      colorData[idx + 2] = b;
      colorData[idx + 3] = 255;

      // Compressed ice ruts have low roughness (0.14-0.32) for crisp specular reflections!
      // Loose snow edges & center ridge are matte (0.82-0.96).
      const rough = clamp(0.88 - rutMask * 0.64 + (micro - 0.5) * 0.12 + edgeMask * 0.08, 0.14, 0.96);
      const rv = Math.round(rough * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      // Ambient occlusion darkens tire ruts slightly and crevices
      const ao = clamp(0.95 - rutMask * 0.28 + (fbm - 0.5) * 0.12, 0.45, 1.0);
      const aov = Math.round(ao * 255);
      aoData[idx] = aov;
      aoData[idx + 1] = aov;
      aoData[idx + 2] = aov;
      aoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const aoMap = new THREE.DataTexture(aoData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 4.4);

  [map, roughnessMap, aoMap, normalMap].forEach((tex) => {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  aoMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Generates alpine granite rock PBR texture set dusted with snow on crevices.
 */
export function createRockTextures(maxAnisotropy: number, size = 256): PbrTextureSet {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const strata = tileableFbm(u, v * 2.5, 6, 5, 0.52);
      const cracks = Math.abs(tileableFbm(u, v, 10, 3, 0.55) - 0.5) * 2;
      const h = clamp(strata * 0.72 + cracks * 0.28, 0, 1);
      height[y * size + x] = h;

      const snowDust = smoothstep(0.66, 0.85, h);
      const baseR = 72 + h * 58;
      const baseG = 78 + h * 58;
      const baseB = 90 + h * 62;

      const idx = (y * size + x) * 4;
      colorData[idx] = Math.round(baseR + (228 - baseR) * snowDust);
      colorData[idx + 1] = Math.round(baseG + (236 - baseG) * snowDust);
      colorData[idx + 2] = Math.round(baseB + (248 - baseB) * snowDust);
      colorData[idx + 3] = 255;

      const rough = clamp(0.62 + (1 - h) * 0.28 + snowDust * 0.14, 0.35, 0.96);
      const rv = Math.round(rough * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      const ao = clamp(0.45 + cracks * 0.55, 0.35, 1);
      const aov = Math.round(ao * 255);
      aoData[idx] = aov;
      aoData[idx + 1] = aov;
      aoData[idx + 2] = aov;
      aoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const aoMap = new THREE.DataTexture(aoData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 5.2);

  [map, roughnessMap, aoMap, normalMap].forEach((tex) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = maxAnisotropy;
    tex.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  aoMap.colorSpace = THREE.NoColorSpace;

  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Generates frosted lake ice normal + roughness texture for planar reflection overlay.
 */
export function createIceSurfaceTextures(maxAnisotropy: number, size = 256): {
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  crackMap: THREE.DataTexture;
} {
  const height = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);
  const crackData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const n1 = tileableFbm(u, v, 4, 4, 0.5);
      const n2 = Math.abs(tileableFbm(u, v, 8, 3, 0.55) - 0.5) * 2.0;
      const crack = smoothstep(0.08, 0.0, n2);
      const frost = smoothstep(0.56, 0.85, n1);
      height[y * size + x] = clamp(0.5 + n1 * 0.25 - crack * 0.42, 0, 1);

      const idx = (y * size + x) * 4;
      const rough = clamp(0.06 + frost * 0.42 + crack * 0.35, 0.04, 0.85);
      const rv = Math.round(rough * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      const c = clamp(frost * 0.45 + crack * 0.72, 0, 1);
      crackData[idx] = Math.round(185 + c * 65);
      crackData[idx + 1] = Math.round(212 + c * 40);
      crackData[idx + 2] = Math.round(238 + c * 17);
      crackData[idx + 3] = Math.round(c * 145);
    }
  }

  const normalMap = heightfieldToNormalTexture(height, size, 2.2);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const crackMap = new THREE.DataTexture(crackData, size, size, THREE.RGBAFormat);

  [normalMap, roughnessMap, crackMap].forEach((t) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAnisotropy;
    t.needsUpdate = true;
  });
  crackMap.colorSpace = THREE.SRGBColorSpace;

  return { normalMap, roughnessMap, crackMap };
}

/**
 * Generates procedural HDRI-like equirectangular environment texture (FloatType or RGBA8 HDR encoded)
 * with Rayleigh + Mie atmospheric sky scattering, glowing alpine sun disc, clouds, and snow ground bounce.
 */
export interface SkyPresetParams {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  zenithColor: THREE.Color;
  horizonColor: THREE.Color;
  groundColor: THREE.Color;
  fogColor: THREE.Color;
  ambientSky: THREE.Color;
  ambientGround: THREE.Color;
  keyIntensity: number;
  hemiIntensity: number;
}

export function getSkyPreset(timeOfDay: TimeOfDay): SkyPresetParams {
  if (timeOfDay === 'noon') {
    return {
      sunDir: new THREE.Vector3(0.42, 0.72, -0.55).normalize(),
      sunColor: new THREE.Color('#fff9ee'),
      zenithColor: new THREE.Color('#1f5aa6'),
      horizonColor: new THREE.Color('#b8d6f0'),
      groundColor: new THREE.Color('#9bb4cc'),
      fogColor: new THREE.Color('#c2d8ec'),
      ambientSky: new THREE.Color('#b7d5f5'),
      ambientGround: new THREE.Color('#7d96ad'),
      keyIntensity: 2.8,
      hemiIntensity: 1.15,
    };
  }
  if (timeOfDay === 'sunset') {
    return {
      sunDir: new THREE.Vector3(-0.62, 0.16, -0.77).normalize(),
      sunColor: new THREE.Color('#ffaa60'),
      zenithColor: new THREE.Color('#1b2e59'),
      horizonColor: new THREE.Color('#e89968'),
      groundColor: new THREE.Color('#4f647d'),
      fogColor: new THREE.Color('#d29a7c'),
      ambientSky: new THREE.Color('#8ea5d4'),
      ambientGround: new THREE.Color('#5a5064'),
      keyIntensity: 2.5,
      hemiIntensity: 0.9,
    };
  }
  // Arctic dawn (default)
  return {
    sunDir: new THREE.Vector3(0.58, 0.24, -0.78).normalize(),
    sunColor: new THREE.Color('#ffdcb0'),
    zenithColor: new THREE.Color('#1f4377'),
    horizonColor: new THREE.Color('#c7d9ec'),
    groundColor: new THREE.Color('#7b93ac'),
    fogColor: new THREE.Color('#b9cee3'),
    ambientSky: new THREE.Color('#a6c5eb'),
    ambientGround: new THREE.Color('#5c738c'),
    keyIntensity: 2.75,
    hemiIntensity: 1.05,
  };
}

export function createProceduralHdriTexture(timeOfDay: TimeOfDay): THREE.DataTexture {
  const preset = getSkyPreset(timeOfDay);
  const width = 256;
  const height = 128;
  // Use RGBA8 with careful dynamic range (works identically on software WebGL & mobile GPUs)
  // PMREMGenerator handles equirectangular textures smoothly with crisp reflections
  const data = new Uint8Array(width * height * 4);
  const dir = new THREE.Vector3();

  for (let y = 0; y < height; y++) {
    const v = 1 - (y + 0.5) / height;
    const phi = (1 - v) * Math.PI; // 0 = zenith, PI = nadir
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const theta = u * Math.PI * 2;
      dir.set(sinPhi * Math.cos(theta), cosPhi, sinPhi * Math.sin(theta)).normalize();

      const elev = dir.y;
      let r = 0;
      let g = 0;
      let b = 0;

      if (elev >= 0) {
        // Rayleigh sky gradient
        const t = Math.pow(elev, 0.52);
        r = THREE.MathUtils.lerp(preset.horizonColor.r, preset.zenithColor.r, t);
        g = THREE.MathUtils.lerp(preset.horizonColor.g, preset.zenithColor.g, t);
        b = THREE.MathUtils.lerp(preset.horizonColor.b, preset.zenithColor.b, t);

        // Mie scattering glow around sun
        const sunDot = Math.max(0, dir.dot(preset.sunDir));
        const mie = Math.pow(sunDot, 12) * 0.55 + Math.pow(sunDot, 120) * 1.4;
        const sunDisc = smoothstep(0.996, 0.9992, sunDot) * 2.2;
        r += preset.sunColor.r * (mie + sunDisc);
        g += preset.sunColor.g * (mie + sunDisc);
        b += preset.sunColor.b * (mie + sunDisc);

        // Subtle high-altitude cirrus clouds
        const cu = (u * 3.0) % 1;
        const cv = clamp(elev * 2.2, 0, 1);
        const cloud = smoothstep(0.56, 0.82, tileableFbm(cu, cv, 4, 3, 0.5)) * smoothstep(0.05, 0.35, elev);
        r = THREE.MathUtils.lerp(r, 1.0, cloud * 0.35);
        g = THREE.MathUtils.lerp(g, 0.98, cloud * 0.35);
        b = THREE.MathUtils.lerp(b, 0.96, cloud * 0.35);

        // Subtle snowy mountain silhouette band for realistic car reflections
        const mtnNoise = tileableFbm(u, 0.25, 10, 3, 0.5);
        const mtnHeight = 0.03 + mtnNoise * 0.09;
        if (elev < mtnHeight) {
          const snowCap = smoothstep(mtnHeight * 0.45, mtnHeight, elev);
          const mr = THREE.MathUtils.lerp(0.22, 0.82, snowCap);
          const mg = THREE.MathUtils.lerp(0.28, 0.88, snowCap);
          const mb = THREE.MathUtils.lerp(0.38, 0.96, snowCap);
          r = THREE.MathUtils.lerp(mr, r, 0.28);
          g = THREE.MathUtils.lerp(mg, g, 0.28);
          b = THREE.MathUtils.lerp(mb, b, 0.28);
        }
      } else {
        // Cool snow bounce light from below
        const t = Math.pow(Math.min(1, -elev), 0.6);
        r = THREE.MathUtils.lerp(preset.horizonColor.r * 0.82, preset.groundColor.r, t);
        g = THREE.MathUtils.lerp(preset.horizonColor.g * 0.85, preset.groundColor.g, t);
        b = THREE.MathUtils.lerp(preset.horizonColor.b * 0.9, preset.groundColor.b, t);
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.round(clamp(Math.pow(r, 1 / 2.2), 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(Math.pow(g, 1 / 2.2), 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(Math.pow(b, 1 / 2.2), 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates custom rally car livery CanvasTexture with racing stripes, chevrons, or duotone hood + number door panel.
 */
export function createCarLiveryTexture(
  baseHex: string,
  accentHex: string,
  livery: LiveryPattern,
  raceNumber: number
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  if (livery === 'stripes') {
    ctx.fillStyle = accentHex;
    ctx.fillRect(size * 0.36, 0, size * 0.08, size);
    ctx.fillRect(size * 0.48, 0, size * 0.16, size);
    // Subtle dark pinstripe
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(size * 0.44, 0, size * 0.02, size);
    ctx.fillRect(size * 0.64, 0, size * 0.02, size);
  } else if (livery === 'chevron') {
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 42;
    for (let i = -2; i < 6; i++) {
      const y = i * 115;
      ctx.beginPath();
      ctx.moveTo(0, y + 120);
      ctx.lineTo(size * 0.5, y);
      ctx.lineTo(size, y + 120);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, size * 0.78, size, size * 0.22);
  } else if (livery === 'duotone') {
    ctx.fillStyle = '#181c24';
    ctx.fillRect(0, 0, size, size * 0.42);
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, size * 0.40, size, size * 0.06);
  }

  // Subtle brushed snow/grit sheen near bottom skirts (procedural realism)
  const grad = ctx.createLinearGradient(0, size * 0.8, 0, size);
  grad.addColorStop(0, 'rgba(230,240,250,0)');
  grad.addColorStop(1, 'rgba(230,240,250,0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, size * 0.8, size, size * 0.2);

  // Clean subtle corner accent panel for racing number
  if (livery !== 'clean') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(size * 0.04, size * 0.04, 128, 72);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 48px "Chakra Petch", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(raceNumber), size * 0.04 + 64, size * 0.04 + 38);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates radial contact shadow texture placed beneath the car.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.12, size / 2, size / 2, size * 0.49);
  grad.addColorStop(0, 'rgba(8, 16, 28, 0.78)');
  grad.addColorStop(0.55, 'rgba(10, 22, 38, 0.42)');
  grad.addColorStop(1, 'rgba(10, 22, 38, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates soft snowflake / spray particle sprite texture.
 */
export function createSnowParticleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.35, 'rgba(235,245,255,0.75)');
  grad.addColorStop(0.7, 'rgba(210,228,248,0.22)');
  grad.addColorStop(1, 'rgba(200,220,245,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates chevron rally sign texture (amber/obsidian directional arrow).
 */
export function createChevronSignTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.moveTo(22, 4);
  ctx.lineTo(68, 4);
  ctx.lineTo(106, h / 2);
  ctx.lineTo(68, h - 4);
  ctx.lineTo(22, h - 4);
  ctx.lineTo(60, h / 2);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates start/finish truss banner texture.
 */
export function createBannerTexture(label: string): THREE.CanvasTexture {
  const w = 512;
  const h = 96;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, 18, h);
  ctx.fillRect(w - 18, 0, 18, h);
  // Checkered edge accents
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#f8fafc' : '#0f172a';
    ctx.fillRect(24, i * 16, 14, 16);
    ctx.fillRect(w - 38, i * 16, 14, 16);
  }
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 38px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, w / 2, h / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates realistic carved snow tire-rut PBR texture set (albedo+alpha, Sobel normal map, roughness map).
 * U = across tire width (0..1): raised sunlit snow walls on edges, depressed AO groove with chevron tread in center.
 * V = along travel direction.
 */
export function createTireTrackTextures(maxAnisotropy: number, size = 128): {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const distCenter = Math.abs(u - 0.5) * 2.0; // 0 = center, 1 = edge

      // Depressed trench inside [-0.58..0.58], raised displaced snow berm at [0.62..0.88]
      const insideGroove = 1.0 - smoothstep(0.46, 0.64, distCenter);
      const bermRidge = Math.exp(-Math.pow((distCenter - 0.74) / 0.14, 2));
      const outerFade = 1.0 - smoothstep(0.78, 1.0, distCenter);

      // Winter rally tire chevron tread pattern inside the recessed groove
      const arrowV = v * 8.0 + Math.abs(u - 0.5) * 2.6;
      const lug = Math.sin(arrowV * Math.PI * 2) * 0.5 + 0.5;
      const centerSipe = 1.0 - Math.exp(-Math.pow((u - 0.5) / 0.06, 2)) * 0.55;
      const grit = tileableFbm(u, v, 8, 3, 0.55);

      const treadDepth = insideGroove * (0.32 + (1 - lug) * 0.16 * centerSipe);
      const h = clamp(0.55 - treadDepth + bermRidge * 0.36 + (grit - 0.5) * 0.08, 0, 1);
      height[y * size + x] = h;

      // Cool arctic shadow AO inside recessed trench; crisp sunlit white on raised edge berms
      const idx = (y * size + x) * 4;
      const rCol = clamp(
        THREE.MathUtils.lerp(245, 86, insideGroove) + bermRidge * 20 - (1 - lug) * insideGroove * 28,
        56,
        255
      );
      const gCol = clamp(
        THREE.MathUtils.lerp(249, 112, insideGroove) + bermRidge * 18 - (1 - lug) * insideGroove * 24,
        80,
        255
      );
      const bCol = clamp(
        THREE.MathUtils.lerp(255, 148, insideGroove) + bermRidge * 12 - (1 - lug) * insideGroove * 16,
        118,
        255
      );

      const alpha = clamp((insideGroove * 0.9 + bermRidge * 0.68) * outerFade, 0, 1);
      colorData[idx] = Math.round(rCol);
      colorData[idx + 1] = Math.round(gCol);
      colorData[idx + 2] = Math.round(bCol);
      colorData[idx + 3] = Math.round(alpha * 255);

      // Compressed icy snow inside groove is glossier; pushed-out snow berm is powdery matte
      const rough = clamp(0.92 - insideGroove * 0.62 + (1 - lug) * 0.14, 0.18, 0.97);
      const rv = Math.round(rough * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 6.8);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);

  [map, normalMap, roughnessMap].forEach((t) => {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAnisotropy;
    t.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;

  return { map, normalMap, roughnessMap };
}

/**
 * Generates weathered Nordic spruce bark / cabin timber PBR textures.
 */
export function createBarkTextures(maxAnisotropy: number, size = 128): {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
} {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const furrows = tileableFbm(u * 3.0, v * 0.8, 6, 4, 0.55);
      const fine = tileableFbm(u * 6.0, v * 2.0, 12, 2, 0.5);
      const h = clamp(furrows * 0.72 + fine * 0.28, 0, 1);
      height[y * size + x] = h;

      const idx = (y * size + x) * 4;
      colorData[idx] = Math.round(clamp(54 + h * 46, 0, 255));
      colorData[idx + 1] = Math.round(clamp(40 + h * 34, 0, 255));
      colorData[idx + 2] = Math.round(clamp(30 + h * 26, 0, 255));
      colorData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 4.5);
  [map, normalMap].forEach((t) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAnisotropy;
    t.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, normalMap };
}

/**
 * Generates crisp pine-needle normal map so spruce branches catch sunlight realistically.
 */
export function createPineNeedleNormalTexture(maxAnisotropy: number, size = 128): THREE.DataTexture {
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const clump = tileableFbm(u, v, 8, 3, 0.55);
      const needles = tileableFbm(u * 2.5, v * 2.5, 16, 2, 0.6);
      height[y * size + x] = clamp(clump * 0.55 + needles * 0.45, 0, 1);
    }
  }
  const normalMap = heightfieldToNormalTexture(height, size, 3.8);
  normalMap.anisotropy = maxAnisotropy;
  return normalMap;
}

/**
 * Generates lush procedural summer alpine meadow grass PBR textures (albedo + Sobel normal + roughness + AO).
 */
export function createSummerGrassTextures(maxAnisotropy: number, size = 256): PbrTextureSet {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const patch = tileableFbm(u, v, 5, 4, 0.55);
      const blades = tileableFbm(u, v, 24, 3, 0.55);
      const dry = tileableFbm(u + 0.31, v + 0.17, 6, 3, 0.5);
      const h = clamp(patch * 0.52 + blades * 0.48, 0, 1);
      height[y * size + x] = h;

      // Blend rich emerald meadow green with subtle sunlit olive/golden dry grass flecks
      const goldMix = smoothstep(0.58, 0.85, dry) * 0.45;
      const r = THREE.MathUtils.lerp(48 + h * 46, 134 + h * 34, goldMix);
      const g = THREE.MathUtils.lerp(88 + h * 64, 136 + h * 32, goldMix);
      const b = THREE.MathUtils.lerp(36 + h * 28, 62 + h * 18, goldMix);
      const idx = (y * size + x) * 4;
      colorData[idx] = Math.round(clamp(r, 0, 255));
      colorData[idx + 1] = Math.round(clamp(g, 0, 255));
      colorData[idx + 2] = Math.round(clamp(b, 0, 255));
      colorData[idx + 3] = 255;

      const rv = Math.round(clamp(0.84 + (1 - blades) * 0.13, 0.72, 0.98) * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      const av = Math.round(clamp(0.68 + h * 0.32, 0.55, 1.0) * 255);
      aoData[idx] = av;
      aoData[idx + 1] = av;
      aoData[idx + 2] = av;
      aoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 3.6);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const aoMap = new THREE.DataTexture(aoData, size, size, THREE.RGBAFormat);

  [map, normalMap, roughnessMap, aoMap].forEach((t) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAnisotropy;
    t.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, normalMap, roughnessMap, aoMap };
}

/**
 * Generates warm packed gravel / dirt summer rally road PBR textures with subtle dual wheel ruts.
 */
export function createGravelRoadTextures(maxAnisotropy: number, size = 256): PbrTextureSet {
  const height = new Float32Array(size * size);
  const colorData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grit = tileableFbm(u, v, 22, 4, 0.58);
      const streak = tileableFbm(u * 2.5, v * 0.5, 8, 3, 0.5);
      // Natural dusty dual rally tracks along left/right of road
      const rutL = Math.exp(-Math.pow((u - 0.31) / 0.085, 2));
      const rutR = Math.exp(-Math.pow((u - 0.69) / 0.085, 2));
      const ruts = Math.max(rutL, rutR);
      // Subtle grassy gravel shoulders
      const shoulder = smoothstep(0.36, 0.5, Math.abs(u - 0.5));
      const h = clamp(0.54 + (grit - 0.5) * 0.36 - ruts * 0.16 + shoulder * 0.14, 0, 1);
      height[y * size + x] = h;

      // Warm compacted clay/gravel base -> slightly darker smooth tire grooves -> olive-green grassy verges
      let r = 136 + grit * 42 + streak * 14 - ruts * 24;
      let g = 114 + grit * 34 + streak * 11 - ruts * 20;
      let b = 86 + grit * 26 + streak * 8 - ruts * 14;
      r = THREE.MathUtils.lerp(r, 76 + grit * 24, shoulder * 0.72);
      g = THREE.MathUtils.lerp(g, 98 + grit * 34, shoulder * 0.72);
      b = THREE.MathUtils.lerp(b, 48 + grit * 18, shoulder * 0.72);

      const idx = (y * size + x) * 4;
      colorData[idx] = Math.round(clamp(r, 0, 255));
      colorData[idx + 1] = Math.round(clamp(g, 0, 255));
      colorData[idx + 2] = Math.round(clamp(b, 0, 255));
      colorData[idx + 3] = 255;

      const rough = clamp(0.92 - ruts * 0.18 + (grit - 0.5) * 0.1, 0.55, 0.98);
      const rv = Math.round(rough * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      const av = Math.round(clamp(0.72 + h * 0.28 - ruts * 0.1, 0.52, 1.0) * 255);
      aoData[idx] = av;
      aoData[idx + 1] = av;
      aoData[idx + 2] = av;
      aoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(colorData, size, size, THREE.RGBAFormat);
  const normalMap = heightfieldToNormalTexture(height, size, 4.4);
  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const aoMap = new THREE.DataTexture(aoData, size, size, THREE.RGBAFormat);

  [map, normalMap, roughnessMap, aoMap].forEach((t) => {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAnisotropy;
    t.needsUpdate = true;
  });
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, normalMap, roughnessMap, aoMap };
}
