// Fast deterministic procedural noise (2D value/gradient noise, fBM, ridged noise)

const PERM = new Uint8Array(512);
const GRAD2: ReadonlyArray<[number, number]> = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
];

export function seedNoise(seed: number): void {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let s = seed >>> 0;
  for (let i = 255; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}

seedNoise(20261230);

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function gradDot(hash: number, x: number, y: number): number {
  const g = GRAD2[hash % GRAD2.length];
  return g[0] * x + g[1] * y;
}

/**
 * Tileable 2D Perlin-style gradient noise in [-1, 1]
 */
export function noise2D(x: number, y: number): number {
  const xi = Math.floor(x) & 255;
  const yi = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);

  const aa = PERM[PERM[xi] + yi];
  const ab = PERM[PERM[xi] + yi + 1];
  const ba = PERM[PERM[xi + 1] + yi];
  const bb = PERM[PERM[xi + 1] + yi + 1];

  const x1 = lerp(gradDot(aa, xf, yf), gradDot(ba, xf - 1, yf), u);
  const x2 = lerp(gradDot(ab, xf, yf - 1), gradDot(bb, xf - 1, yf - 1), u);
  return lerp(x1, x2, v);
}

/**
 * Tileable 2D periodic gradient noise (seamless repeat across [0, period))
 */
export function tileableNoise2D(x: number, y: number, period: number): number {
  const p = Math.max(1, Math.round(period));
  const xi0 = ((Math.floor(x) % p) + p) % p;
  const yi0 = ((Math.floor(y) % p) + p) % p;
  const xi1 = (xi0 + 1) % p;
  const yi1 = (yi0 + 1) % p;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);

  const aa = PERM[PERM[xi0 & 255] + (yi0 & 255)];
  const ab = PERM[PERM[xi0 & 255] + (yi1 & 255)];
  const ba = PERM[PERM[xi1 & 255] + (yi0 & 255)];
  const bb = PERM[PERM[xi1 & 255] + (yi1 & 255)];

  const x1 = lerp(gradDot(aa, xf, yf), gradDot(ba, xf - 1, yf), u);
  const x2 = lerp(gradDot(ab, xf, yf - 1), gradDot(bb, xf - 1, yf - 1), u);
  return lerp(x1, x2, v);
}

/**
 * Fractional Brownian Motion (fBM) in roughly [-1, 1]
 */
export function fbm2D(x: number, y: number, octaves = 4, lacunarity = 2.0, gain = 0.5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2D(x * freq, y * freq);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum / norm;
}

/**
 * Seamless tileable fBM in [0, 1]
 */
export function tileableFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves = 4,
  gain = 0.5
): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const p = basePeriod * freq;
    sum += amp * tileableNoise2D(u * p, v * p, p);
    norm += amp;
    freq *= 2;
    amp *= gain;
  }
  return (sum / norm) * 0.5 + 0.5;
}

/**
 * Ridged multifractal noise for sharp alpine mountain ridges [0, 1]
 */
export function ridged2D(x: number, y: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise2D(x * freq, y * freq));
    n = n * n * weight;
    weight = Math.min(1, Math.max(0.2, n * 1.8));
    sum += n * amp;
    norm += amp;
    freq *= 2.05;
    amp *= 0.5;
  }
  return sum / norm;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
