import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { fbm2D, ridged2D, smoothstep, clamp } from './noise';
import {
  createBannerTexture,
  createBarkTextures,
  createChevronSignTexture,
  createGravelRoadTextures,
  createIceSurfaceTextures,
  createPineNeedleNormalTexture,
  createRockTextures,
  createSnowRoadTextures,
  createSnowTerrainTextures,
  createSummerGrassTextures,
} from './textures';
import type { SnowDeformUniforms } from './snowDeformation';
import type { WaterWakeUniforms } from './waterWake';
import type { StageId } from './types';

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  rz: number;
  t: number; // 0..1 progress
  width: number;
  isIce: boolean;
  curvature: number;
}

export interface TrackQueryResult {
  height: number;
  roadHeight: number;
  distFromCenter: number;
  signedOffset: number; // +right, -left
  roadWidth: number;
  sample: TrackSample;
  sampleIndex: number;
  surface: 'packed' | 'ice' | 'deep_snow' | 'water';
  offTrack: boolean;
  normalY: number;
  slopeX: number;
  slopeZ: number;
}

export interface TrackCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock' | 'post' | 'cabin' | 'fence';
}

export interface BuiltTrack {
  stageId: StageId;
  group: THREE.Group;
  samples: TrackSample[];
  roadWidth: number;
  totalLength: number;
  minimapPoints: Array<{ x: number; z: number }>;
  checkpoints: Array<{ sampleIndex: number; pos: THREE.Vector3; dir: THREE.Vector3 }>;
  colliders: TrackCollider[];
  isSummer: boolean;
  reflector: Reflector | null;
  iceOverlay: THREE.Mesh | null;
  waterMat: THREE.ShaderMaterial | null;
  lakeY: number;
  lakeInfo: { x: number; z: number; rx: number; rz: number };
  cabinPoints: Array<{ x: number; z: number }>;
  worldRadius: number;
  garageSpot: { pos: THREE.Vector3; heading: number };
  query: (x: number, z: number) => TrackQueryResult;
  queryHeightFast: (x: number, z: number) => { height: number; isIce: boolean };
  getTerrainHeight: (x: number, z: number) => number;
  dispose: () => void;
}

function getStageControlPoints(stageId: StageId): Array<{ x: number; y: number; z: number; ice?: boolean }> {
  if (stageId === 'glacier_pass') {
    return [
      { x: 0, y: 2.0, z: 0 },
      { x: 0, y: 3.0, z: -78 },
      { x: 42, y: 5.2, z: -135 },
      { x: 112, y: 8.5, z: -148 },
      { x: 158, y: 12.0, z: -102 },
      { x: 146, y: 14.2, z: -38 },
      { x: 96, y: 11.4, z: -10 },
      { x: 108, y: 7.2, z: 46, ice: true },
      { x: 152, y: 4.5, z: 96, ice: true },
      { x: 116, y: 3.0, z: 152 },
      { x: 42, y: 3.6, z: 168 },
      { x: -34, y: 5.8, z: 142 },
      { x: -92, y: 7.5, z: 92 },
      { x: -116, y: 5.2, z: 24 },
      { x: -72, y: 2.8, z: 28 },
      { x: -24, y: 2.2, z: 54 },
    ];
  }
  if (stageId === 'summer_valley') {
    // Sweeping sunlit valley loop curving around a wide unfrozen emerald river & lake (zero snow, zero ice)
    return [
      { x: 0, y: 1.8, z: 0 },
      { x: -12, y: 2.5, z: -74 },
      { x: 18, y: 4.8, z: -138 },
      { x: 92, y: 7.4, z: -158 },
      { x: 158, y: 5.2, z: -112 },
      { x: 176, y: 2.6, z: -38 },
      { x: 148, y: 1.9, z: 32 },
      { x: 154, y: 3.8, z: 102 },
      { x: 112, y: 6.6, z: 152 },
      { x: 38, y: 7.8, z: 162 },
      { x: -34, y: 5.4, z: 132 },
      { x: -94, y: 3.0, z: 86 },
      { x: -96, y: 2.2, z: 22 },
      { x: -48, y: 1.9, z: 42 },
    ];
  }
  // tromso_fjord (default fast sweeping curves alongside a frozen reflective fjord lake)
  return [
    { x: 0, y: 1.6, z: 0 },
    { x: 0, y: 2.0, z: -85 },
    { x: 34, y: 3.2, z: -148 },
    { x: 105, y: 4.6, z: -164 },
    { x: 166, y: 3.8, z: -116 },
    { x: 178, y: 2.2, z: -42, ice: true },
    { x: 152, y: 1.8, z: 28, ice: true },
    { x: 166, y: 2.8, z: 96 },
    { x: 128, y: 4.8, z: 148 },
    { x: 52, y: 5.5, z: 160 },
    { x: -22, y: 4.0, z: 130 },
    { x: -78, y: 2.4, z: 96 },
    { x: -86, y: 1.8, z: 36 },
    { x: -46, y: 1.6, z: 38 },
  ];
}

function addSnowSubsurfaceShader(
  mat: THREE.MeshStandardMaterial,
  deform?: SnowDeformUniforms,
  isRoad = false
): void {
  mat.customProgramCacheKey = () => (deform ? (isRoad ? 'snow-deform-road-v1' : 'snow-deform-terr-v1') : 'snow-sss-v1');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = { value: new THREE.Vector3(0.58, 0.24, -0.78).normalize() };
    if (deform) {
      shader.uniforms.uSnowDeformMap = deform.uSnowDeformMap;
      shader.uniforms.uSnowDeformOrigin = deform.uSnowDeformOrigin;
      shader.uniforms.uSnowDeformSize = deform.uSnowDeformSize;
      shader.uniforms.uSnowTexelWorld = deform.uSnowTexelWorld;
      shader.uniforms.uRutRelief = { value: isRoad ? 3.2 : 4.4 };

      shader.vertexShader =
        `varying vec3 vSnowWorldPos;\n` +
        `varying vec3 vSnowAxisX;\n` +
        `varying vec3 vSnowAxisZ;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `
          #include <worldpos_vertex>
          vSnowWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vSnowAxisX = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
          vSnowAxisZ = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
          `
        );

      shader.fragmentShader =
        `uniform vec3 uSunDir;\n` +
        `uniform sampler2D uSnowDeformMap;\n` +
        `uniform vec2 uSnowDeformOrigin;\n` +
        `uniform float uSnowDeformSize;\n` +
        `uniform float uSnowTexelWorld;\n` +
        `uniform float uRutRelief;\n` +
        `varying vec3 vSnowWorldPos;\n` +
        `varying vec3 vSnowAxisX;\n` +
        `varying vec3 vSnowAxisZ;\n` +
        shader.fragmentShader
          .replace(
            '#include <color_fragment>',
            `
            #include <color_fragment>
            vec2 _snowUv = (vSnowWorldPos.xz - uSnowDeformOrigin) / uSnowDeformSize;
            float _snowEdge = min(min(_snowUv.x, 1.0 - _snowUv.x), min(_snowUv.y, 1.0 - _snowUv.y));
            float _snowMask = smoothstep(0.0, 0.09, _snowEdge);
            vec4 _defC = vec4(0.0);
            float _rutGradX = 0.0;
            float _rutGradZ = 0.0;
            if (_snowMask > 0.001) {
              _defC = texture2D(uSnowDeformMap, _snowUv);
              float _tStep = uSnowTexelWorld / uSnowDeformSize;
              vec4 _dL = texture2D(uSnowDeformMap, _snowUv - vec2(_tStep, 0.0));
              vec4 _dR = texture2D(uSnowDeformMap, _snowUv + vec2(_tStep, 0.0));
              vec4 _dD = texture2D(uSnowDeformMap, _snowUv - vec2(0.0, _tStep));
              vec4 _dU = texture2D(uSnowDeformMap, _snowUv + vec2(0.0, _tStep));
              float _hL = _dL.g * 0.78 - _dL.r * 1.35;
              float _hR = _dR.g * 0.78 - _dR.r * 1.35;
              float _hD = _dD.g * 0.78 - _dD.r * 1.35;
              float _hU = _dU.g * 0.78 - _dU.r * 1.35;
              _rutGradX = (_hL - _hR) * uRutRelief * _snowMask;
              _rutGradZ = (_hD - _hU) * uRutRelief * _snowMask;

              // Deep cool-blue ambient occlusion inside the carved trench floor
              float _aoDepth = clamp(_defC.b * 0.92 + _defC.r * 0.35, 0.0, 1.0) * _snowMask;
              vec3 _trenchTint = vec3(0.42, 0.56, 0.76);
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * _trenchTint, _aoDepth * 0.72);

              // Crisp bright sunlit powder on raised berm edges
              float _bermAmt = _defC.g * _snowMask;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.96, 0.98, 1.0), _bermAmt * 0.28);

              // Stud scratches on icy road stretches
              float _iceSc = _defC.a * _snowMask;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.92, 0.99), _iceSc * 0.42);
            }
            `
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `
            #include <roughnessmap_fragment>
            if (_snowMask > 0.001) {
              // Compacted snow groove floor becomes slightly smoother/glossier; raised powder stays matte
              roughnessFactor = mix(roughnessFactor, 0.56, _defC.b * _snowMask * 0.78);
              roughnessFactor = mix(roughnessFactor, 0.98, _defC.g * _snowMask * 0.65);
            }
            `
          )
          .replace(
            '#include <normal_fragment_maps>',
            `
            #include <normal_fragment_maps>
            if (_snowMask > 0.001 && (abs(_rutGradX) + abs(_rutGradZ)) > 0.002) {
              normal = normalize(normal + vSnowAxisX * _rutGradX + vSnowAxisZ * _rutGradZ);
            }
            `
          )
          .replace(
            '#include <dithering_fragment>',
            `
            // Subtle cool-blue snow subsurface scatter & crisp sunlit micro-crystal sparkle glints
            vec3 snowViewDir = normalize(vViewPosition);
            vec3 snowN = normalize(vNormal);
            float snowFresnel = pow(1.0 - max(0.0, dot(snowN, snowViewDir)), 3.2);
            gl_FragColor.rgb += vec3(0.06, 0.12, 0.22) * snowFresnel * 0.38;
            // Pin-point diamond snow glints that shimmer gently as camera moves (distance-gated, non-noisy)
            float glintDist = length(vViewPosition);
            if (glintDist < 65.0) {
              vec2 gCell = floor(vSnowWorldPos.xz * 7.5);
              float gRand = fract(sin(dot(gCell, vec2(127.1, 311.7))) * 43758.5453);
              float gMask = step(0.982, gRand);
              float gPhase = sin(gRand * 92.0 + dot(snowViewDir, vec3(19.0, 23.0, 17.0))) * 0.5 + 0.5;
              float gSpec = pow(gPhase, 10.0) * gMask * (1.0 - smoothstep(16.0, 65.0, glintDist));
              float noRut = 1.0 - clamp(_defC.r + _defC.b * 0.5, 0.0, 0.85);
              gl_FragColor.rgb += vec3(0.95, 0.97, 1.0) * gSpec * noRut * 0.42;
            }
            #include <dithering_fragment>
            `
          );
    } else {
      shader.fragmentShader =
        `uniform vec3 uSunDir;\n` +
        shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          `
          // Subtle cool-blue snow subsurface scatter & grazing ice sheen
          vec3 snowViewDir = normalize(vViewPosition);
          float snowFresnel = pow(1.0 - max(0.0, dot(normalize(vNormal), snowViewDir)), 3.2);
          gl_FragColor.rgb += vec3(0.08, 0.14, 0.24) * snowFresnel * 0.42;
          #include <dithering_fragment>
          `
        );
    }
    mat.userData.shader = shader;
  };
}

export function buildTrack(
  stageId: StageId,
  maxAnisotropy: number,
  isSoftwareGl: boolean,
  enablePlanarReflections: boolean,
  deformUniforms?: SnowDeformUniforms,
  wakeUniforms?: WaterWakeUniforms
): BuiltTrack {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const isSummer = stageId === 'summer_valley';
  const roadWidth = isSummer ? 12.4 : stageId === 'glacier_pass' ? 11.2 : 12.6;
  const controlDefs = getStageControlPoints(stageId);
  const curve = new THREE.CatmullRomCurve3(
    controlDefs.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    true,
    'catmullrom',
    0.45
  );

  const sampleCount = 340;
  const totalLength = curve.getLength();
  const samples: TrackSample[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount;
    const p = curve.getPointAt(t);
    const tangent = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, up).normalize();

    // Mark ice patches near control points flagged as ice (plus deterministic fjord stretch)
    let isIce = false;
    for (const c of controlDefs) {
      if (!c.ice) continue;
      const d = Math.hypot(p.x - c.x, p.z - c.z);
      if (d < 46) {
        isIce = true;
        break;
      }
    }

    samples.push({
      x: p.x,
      y: p.y,
      z: p.z,
      tx: tangent.x,
      ty: tangent.y,
      tz: tangent.z,
      rx: right.x,
      rz: right.z,
      t,
      width: roadWidth,
      isIce,
      curvature: 0,
    });
  }

  // Compute curvature for chevron sign placement
  for (let i = 0; i < sampleCount; i++) {
    const prev = samples[(i - 3 + sampleCount) % sampleCount];
    const next = samples[(i + 3) % sampleCount];
    const cross = prev.tx * next.tz - prev.tz * next.tx;
    samples[i].curvature = cross;
  }

  // Spatial lookup grid for ultra-fast nearest-sample queries
  const lakeCenter = stageId === 'glacier_pass'
    ? new THREE.Vector2(30, 82)
    : isSummer
      ? new THREE.Vector2(56, -12)
      : new THREE.Vector2(62, -16);
  const lakeRadiusX = stageId === 'glacier_pass' ? 56 : isSummer ? 74 : 74;
  const lakeRadiusZ = stageId === 'glacier_pass' ? 46 : isSummer ? 92 : 86;
  const lakeY = stageId === 'glacier_pass' ? 0.85 : isSummer ? 0.72 : 0.7;

  let lastHintIdx = 0;

  // O(1) cached local window lookup around lastHintIdx with automatic global fallback
  const findNearestSample = (x: number, z: number, useHint = false) => {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    if (useHint) {
      const window = 18;
      for (let off = -window; off <= window; off++) {
        const i = (lastHintIdx + off + sampleCount) % sampleCount;
        const s = samples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    // Fallback coarse-to-fine scan if far from hint (or initial build)
    if (!useHint || bestDistSq > 900) {
      for (let i = 0; i < sampleCount; i += 4) {
        const s = samples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
      const center = bestIdx;
      for (let off = -4; off <= 4; off++) {
        const i = (center + off + sampleCount) % sampleCount;
        const s = samples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    if (useHint) lastHintIdx = bestIdx;
    const s = samples[bestIdx];
    const dx = x - s.x;
    const dz = z - s.z;
    const signedOffset = dx * s.rx + dz * s.rz;
    return {
      index: bestIdx,
      dist: Math.sqrt(bestDistSq),
      signedOffset,
      sample: s,
    };
  };

  // Terrain heightfield from a precomputed nearest sample (avoids redundant sample scans!)
  const getTerrainHeightWithSample = (
    x: number,
    z: number,
    n: { dist: number; sample: TrackSample }
  ): number => {
    const roadH = n.sample.y;
    const d = n.dist;

    // Lake basin depression
    const lx = (x - lakeCenter.x) / lakeRadiusX;
    const lz = (z - lakeCenter.y) / lakeRadiusZ;
    const lakeDist = Math.sqrt(lx * lx + lz * lz);
    const insideLake = smoothstep(1.18, 0.78, lakeDist);

    // Base rolling snow hills
    const rolling = fbm2D(x * 0.0085, z * 0.0085, 4) * 14.0 + fbm2D(x * 0.025, z * 0.025, 3) * 2.4;
    // Outer majestic alpine mountain ring
    const centerDist = Math.hypot(x - 42, z);
    const mountainRing = smoothstep(138, 330, centerDist);
    const peaks = ridged2D(x * 0.0042 + 4.1, z * 0.0042 - 2.3, 4) * 112.0;
    const rawHeight = 1.6 + rolling * smoothstep(22, 90, d) + mountainRing * peaks;

    // Smooth road bank carving: slightly flat on road, raised soft snow berm just outside shoulder
    const halfW = n.sample.width * 0.5;
    const roadBlend = smoothstep(halfW + 19, halfW + 1.5, d);
    const bermProfile = Math.exp(-Math.pow((d - (halfW + 2.4)) / 2.2, 2)) * 1.15;

    let h = THREE.MathUtils.lerp(rawHeight, roadH - 0.05, roadBlend) + bermProfile * (1 - insideLake * 0.7);

    // Lower inside lake basin below reflective ice plane (except where road crosses bank)
    if (insideLake > 0.01) {
      const basinDepth = lakeY - 1.2;
      const lakeMix = insideLake * (1 - smoothstep(halfW + 5.5, halfW + 0.5, d));
      h = THREE.MathUtils.lerp(h, basinDepth, lakeMix);
    }

    return h;
  };

  // Terrain heightfield function combining procedural ridged mountains + carved rally road + frozen lake basin
  const getTerrainHeight = (x: number, z: number): number => {
    return getTerrainHeightWithSample(x, z, findNearestSample(x, z));
  };

  // Generate PBR textures (summer meadow/gravel vs winter snow/ice)
  const terrainTex = isSummer
    ? createSummerGrassTextures(maxAnisotropy, 256)
    : createSnowTerrainTextures(maxAnisotropy, 256);
  terrainTex.map.repeat.set(32, 32);
  terrainTex.normalMap.repeat.set(32, 32);
  terrainTex.roughnessMap.repeat.set(32, 32);
  terrainTex.aoMap.repeat.set(32, 32);

  const roadTex = isSummer
    ? createGravelRoadTextures(maxAnisotropy, 256)
    : createSnowRoadTextures(maxAnisotropy, 256);
  roadTex.map.repeat.set(1, 78);
  roadTex.normalMap.repeat.set(1, 78);
  roadTex.roughnessMap.repeat.set(1, 78);
  roadTex.aoMap.repeat.set(1, 78);

  const rockTex = createRockTextures(maxAnisotropy, 256);
  const iceTex = isSummer ? null : createIceSurfaceTextures(maxAnisotropy, 256);
  if (iceTex) {
    iceTex.normalMap.repeat.set(6, 6);
    iceTex.roughnessMap.repeat.set(6, 6);
    iceTex.crackMap.repeat.set(5, 5);
  }

  const barkTex = createBarkTextures(maxAnisotropy, 128);
  barkTex.map.repeat.set(1, 2);
  barkTex.normalMap.repeat.set(1, 2);
  const pineNeedleNormal = createPineNeedleNormalTexture(maxAnisotropy, 128);
  pineNeedleNormal.repeat.set(2, 2);

  disposables.push(
    terrainTex.map, terrainTex.normalMap, terrainTex.roughnessMap, terrainTex.aoMap,
    roadTex.map, roadTex.normalMap, roadTex.roughnessMap, roadTex.aoMap,
    rockTex.map, rockTex.normalMap, rockTex.roughnessMap, rockTex.aoMap,
    barkTex.map, barkTex.normalMap, pineNeedleNormal
  );
  if (iceTex) {
    disposables.push(iceTex.normalMap, iceTex.roughnessMap, iceTex.crackMap);
  }

  // 1. Build sculpted alpine terrain mesh (optimized segments for silky desktop & mobile FPS)
  const terrainSize = 860;
  const terrainSegs = 100;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs);
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i) + 42;
    const vz = tPos.getZ(i);
    const vy = getTerrainHeight(vx, vz);
    tPos.setX(i, vx);
    tPos.setY(i, vy);
    tPos.setZ(i, vz);
  }
  terrainGeo.computeVertexNormals();
  terrainGeo.setAttribute('uv2', terrainGeo.attributes.uv);

  const tNorm = terrainGeo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const vy = tPos.getY(i);
    const ny = tNorm.getY(i);
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i);
    const nShade = 0.90 + fbm2D(vx * 0.04, vz * 0.04, 2) * 0.14;
    if (isSummer) {
      // Lush summer meadow greens, damp warm sandy riverbank near lakeY, mossy slate rock cliffs (ZERO snow!)
      const rockFactor = smoothstep(0.79, 0.50, ny) * smoothstep(5, 24, vy);
      const meadowMix = clamp(fbm2D(vx * 0.015 + 3.7, vz * 0.015 - 1.9, 2) * 0.5 + 0.5, 0, 1);
      const shoreBand = smoothstep(lakeY + 1.55, lakeY + 0.15, vy);
      const highMeadow = smoothstep(26, 68, vy);

      let gR = THREE.MathUtils.lerp(0.68, 0.96, meadowMix);
      let gG = THREE.MathUtils.lerp(0.84, 1.02, meadowMix);
      let gB = THREE.MathUtils.lerp(0.56, 0.66, meadowMix);
      // Warm sandy pebble bank along unfrozen river edge
      gR = THREE.MathUtils.lerp(gR, 0.84, shoreBand * 0.72);
      gG = THREE.MathUtils.lerp(gG, 0.74, shoreBand * 0.72);
      gB = THREE.MathUtils.lerp(gB, 0.54, shoreBand * 0.72);
      // Alpine dark green/slate high ridges
      gR = THREE.MathUtils.lerp(gR, 0.48, highMeadow * 0.45);
      gG = THREE.MathUtils.lerp(gG, 0.54, highMeadow * 0.45);
      gB = THREE.MathUtils.lerp(gB, 0.44, highMeadow * 0.45);
      // Granite cliff walls
      gR = THREE.MathUtils.lerp(gR, 0.36, rockFactor) * nShade;
      gG = THREE.MathUtils.lerp(gG, 0.37, rockFactor) * nShade;
      gB = THREE.MathUtils.lerp(gB, 0.35, rockFactor) * nShade;
      tmpColor.setRGB(gR, gG, gB);
    } else {
      // Steep alpine rock faces show dark granite slate; flats & peaks stay luminous snow
      const rockFactor = smoothstep(0.76, 0.48, ny) * smoothstep(6, 26, vy);
      const highSnow = smoothstep(28, 72, vy);
      const winterShade = 0.92 + fbm2D(vx * 0.04, vz * 0.04, 2) * 0.08;
      const baseR = THREE.MathUtils.lerp(0.92, 0.24, rockFactor) * winterShade;
      const baseG = THREE.MathUtils.lerp(0.95, 0.28, rockFactor) * winterShade;
      const baseB = THREE.MathUtils.lerp(1.0, 0.34, rockFactor) * winterShade;
      tmpColor.setRGB(
        THREE.MathUtils.lerp(baseR, 0.95, highSnow * 0.55),
        THREE.MathUtils.lerp(baseG, 0.97, highSnow * 0.55),
        THREE.MathUtils.lerp(baseB, 1.0, highSnow * 0.55)
      );
    }
    tColors[i * 3] = tmpColor.r;
    tColors[i * 3 + 1] = tmpColor.g;
    tColors[i * 3 + 2] = tmpColor.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));

  const terrainMat = new THREE.MeshStandardMaterial({
    map: terrainTex.map,
    normalMap: terrainTex.normalMap,
    normalScale: new THREE.Vector2(isSummer ? 1.25 : 1.15, isSummer ? 1.25 : 1.15),
    roughnessMap: terrainTex.roughnessMap,
    roughness: isSummer ? 0.94 : 0.96,
    metalness: isSummer ? 0.01 : 0.02,
    aoMap: terrainTex.aoMap,
    aoMapIntensity: isSummer ? 0.78 : 0.72,
    vertexColors: true,
  });
  if (!isSummer) {
    addSnowSubsurfaceShader(terrainMat, deformUniforms, false);
  }

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);
  disposables.push(terrainGeo, terrainMat);

  // 2. Build continuous snow rally road ribbon (elevated +0.06 above carved terrain, polygonOffset safe)
  const roadVerts: number[] = [];
  const roadUvs: number[] = [];
  const roadIndices: number[] = [];
  const roadColors: number[] = [];
  const cols = 4; // cross-section vertices for subtle camber/crown
  let accumDist = 0;

  for (let i = 0; i <= sampleCount; i++) {
    const s = samples[i % sampleCount];
    const prev = samples[(i - 1 + sampleCount) % sampleCount];
    if (i > 0) {
      accumDist += Math.hypot(s.x - prev.x, s.z - prev.z);
    }
    const vCoord = accumDist / 16.0;
    const hw = s.width * 0.58; // Slight skirt overlap into snow banks

    for (let c = 0; c <= cols; c++) {
      const frac = c / cols;
      const lateral = (frac - 0.5) * 2 * hw;
      const px = s.x + s.rx * lateral;
      const pz = s.z + s.rz * lateral;
      // Subtle convex rally crown and depressed edge blend
      const crown = (1 - Math.abs(frac - 0.5) * 2) * 0.08;
      const skirtDrop = (c === 0 || c === cols) ? -0.35 : 0.06;
      roadVerts.push(px, s.y + crown + skirtDrop, pz);
      roadUvs.push(frac, vCoord);

      if (isSummer) {
        // Warm compacted gravel road with subtle edge shading into grassy shoulders
        roadColors.push(0.98, 0.94, 0.88);
      } else if (s.isIce) {
        // Icy blue sheen on frozen sections
        roadColors.push(0.76, 0.87, 0.98);
      } else {
        roadColors.push(0.95, 0.97, 1.0);
      }
    }

    if (i < sampleCount) {
      const rowA = i * (cols + 1);
      const rowB = (i + 1) * (cols + 1);
      for (let c = 0; c < cols; c++) {
        roadIndices.push(rowA + c, rowB + c, rowA + c + 1);
        roadIndices.push(rowA + c + 1, rowB + c, rowB + c + 1);
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadVerts, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeo.setAttribute('uv2', new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeo.setAttribute('color', new THREE.Float32BufferAttribute(roadColors, 3));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();

  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex.map,
    normalMap: roadTex.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: roadTex.roughnessMap,
    roughness: 0.92,
    metalness: 0.08,
    aoMap: roadTex.aoMap,
    aoMapIntensity: 0.85,
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  if (!isSummer) {
    addSnowSubsurfaceShader(roadMat, deformUniforms, true);
  }

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);
  disposables.push(roadGeo, roadMat);

  // 3. Lake Surface: Realistic Animated Unfrozen River/Lake Water (Summer) OR Frozen Reflective Ice (Winter)
  const lakeGeo = new THREE.CircleGeometry(1, isSummer ? 56 : 48);
  lakeGeo.scale(lakeRadiusX * 0.99, lakeRadiusZ * 0.99, 1);

  let reflector: Reflector | null = null;
  let iceOverlay: THREE.Mesh | null = null;
  let waterMat: THREE.ShaderMaterial | null = null;

  if (isSummer) {
    // Shared animated clock so underwater riverbed caustics & surface waves stay perfectly synced
    const sharedWaterTime = { value: 0.0 };

    // 3A. Contoured Visible Riverbed (pebbles, golden sandbars, mossy river silt & dancing sunlight caustics!)
    const bedSegs = 40;
    const bedGeo = new THREE.PlaneGeometry(lakeRadiusX * 2.02, lakeRadiusZ * 2.02, bedSegs, bedSegs);
    bedGeo.rotateX(-Math.PI / 2);
    const bPos = bedGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bPos.count; i++) {
      const bx = bPos.getX(i);
      const bz = bPos.getZ(i);
      const rNorm = Math.hypot(bx / lakeRadiusX, bz / lakeRadiusZ);
      // Shallow gravel shelf near shoreline dropping smoothly into a real ~1.45m deep river channel
      const depthCurve = smoothstep(1.02, 0.25, rNorm);
      const sandRipple = fbm2D((bx + lakeCenter.x) * 0.06, (bz + lakeCenter.y) * 0.06, 2) * 0.16;
      const bedY = lakeY - 0.14 - depthCurve * 1.32 + sandRipple;
      bPos.setY(i, Math.min(lakeY - 0.08, bedY));
    }
    bedGeo.computeVertexNormals();

    const bedMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: sharedWaterTime,
        uSunColor: { value: new THREE.Color('#fff2d4') },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;
        void main() {
          vLocalUv = uv - 0.5;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunColor;
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;

        float hash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x),
            mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        // Rounded river pebble cellular pattern
        float pebblePattern(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          float minD = 1.0;
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec2 g = vec2(float(x), float(y));
              vec2 o = vec2(hash2(i + g), hash2(i + g + 17.3));
              float d = length(g + o * 0.72 - f);
              minD = min(minD, d);
            }
          }
          return clamp(1.0 - minD * 1.45, 0.0, 1.0);
        }

        void main() {
          float rDist = length(vLocalUv * 2.0);
          if (rDist > 1.03) discard;

          vec2 wp = vWorldPos.xz;
          float sandPatch = vnoise(wp * 0.14);
          float siltPatch = vnoise(wp * 0.08 + vec2(5.1, -2.3));
          float pebA = pebblePattern(wp * 1.15);
          float pebB = pebblePattern(wp * 2.2 + vec2(3.7, 1.9));
          float stones = max(pebA * 0.85, pebB * 0.55);

          // Warm golden river sandbar -> wet river cobbles -> mossy dark teal center silt
          vec3 sandCol = vec3(0.56, 0.49, 0.34);
          vec3 pebbleCol = mix(vec3(0.28, 0.27, 0.24), vec3(0.49, 0.44, 0.36), vnoise(wp * 0.85));
          vec3 siltCol = vec3(0.09, 0.22, 0.23);

          vec3 col = mix(sandCol, pebbleCol, smoothstep(0.22, 0.65, stones + sandPatch * 0.25));
          float depthFactor = smoothstep(0.96, 0.35, rDist);
          col = mix(col, siltCol, depthFactor * (0.48 + siltPatch * 0.28));

          // Animated golden-cyan underwater sun caustic web dancing across the riverbed!
          vec2 cUv1 = wp * 0.42 + vec2(uTime * 0.22, uTime * 0.11);
          vec2 cUv2 = wp * 0.58 + vec2(-uTime * 0.18, uTime * 0.20);
          float c1 = abs(vnoise(cUv1) - 0.5);
          float c2 = abs(vnoise(cUv2) - 0.5);
          float caustic = smoothstep(0.22, 0.02, c1 + c2 * 0.85);
          float shallowVis = 1.0 - depthFactor * 0.55;
          col += uSunColor * vec3(0.45, 0.72, 0.76) * caustic * 0.52 * shallowVis;

          // Subtle Beer-Lambert depth darkening towards the deep center
          col *= mix(1.0, 0.52, depthFactor * 0.72);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const bedMesh = new THREE.Mesh(bedGeo, bedMat);
    bedMesh.position.set(lakeCenter.x, 0, lakeCenter.y);
    bedMesh.renderOrder = 0;
    group.add(bedMesh);
    disposables.push(bedGeo, bedMat);

    // 3B. Real 3D Submerged River Boulders & Shoreline Cobbles (gives unmistakable physical depth!)
    const cobbleGeo = new THREE.DodecahedronGeometry(1.0, 1);
    const cp = cobbleGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < cp.count; i++) {
      const vx = cp.getX(i), vy = cp.getY(i), vz = cp.getZ(i);
      const disp = 0.82 + fbm2D(vx * 1.4, vz * 1.4 + vy, 2) * 0.28;
      cp.setXYZ(i, vx * disp * 1.25, vy * disp * 0.58, vz * disp * 1.12);
    }
    cobbleGeo.computeVertexNormals();
    const cobbleMat = new THREE.MeshStandardMaterial({
      color: 0x5c5c52,
      roughness: 0.42,
      metalness: 0.06,
      map: rockTex.map,
      normalMap: rockTex.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
    });
    const cobbleCount = 42;
    const cobbleInst = new THREE.InstancedMesh(cobbleGeo, cobbleMat, cobbleCount);
    const _cMat = new THREE.Matrix4();
    const _cPos = new THREE.Vector3();
    const _cQuat = new THREE.Quaternion();
    const _cScale = new THREE.Vector3();
    const _cUp = new THREE.Vector3(0, 1, 0);
    const _cCol = new THREE.Color();
    let crng = 8821;
    const crand = () => {
      crng = (crng * 1664525 + 1013904223) >>> 0;
      return crng / 4294967296;
    };
    for (let i = 0; i < cobbleCount; i++) {
      const ang = (i / cobbleCount) * Math.PI * 2 + (crand() - 0.5) * 0.35;
      // Place mostly along shallow crystal banks and mid-river shoals
      const rFrac = i < 28 ? 0.55 + crand() * 0.39 : 0.16 + crand() * 0.38;
      const rx = lakeCenter.x + Math.cos(ang) * lakeRadiusX * rFrac;
      const rz = lakeCenter.y + Math.sin(ang) * lakeRadiusZ * rFrac;
      const depthCurve = smoothstep(1.02, 0.25, rFrac);
      const ry = lakeY - 0.18 - depthCurve * 1.15;
      const s = i < 16 ? 0.9 + crand() * 1.55 : 0.55 + crand() * 0.95;
      _cPos.set(rx, ry + s * 0.18, rz);
      _cQuat.setFromAxisAngle(_cUp, crand() * Math.PI * 2);
      _cScale.set(s * (0.9 + crand() * 0.4), s * (0.65 + crand() * 0.45), s * (0.9 + crand() * 0.4));
      _cMat.compose(_cPos, _cQuat, _cScale);
      cobbleInst.setMatrixAt(i, _cMat);
      const tone = 0.62 + crand() * 0.35;
      _cCol.setRGB(tone * 0.96, tone * 0.94, tone * 0.85);
      cobbleInst.setColorAt(i, _cCol);
    }
    cobbleInst.instanceMatrix.needsUpdate = true;
    if (cobbleInst.instanceColor) cobbleInst.instanceColor.needsUpdate = true;
    cobbleInst.computeBoundingSphere();
    cobbleInst.renderOrder = 0;
    group.add(cobbleInst);
    disposables.push(cobbleGeo, cobbleMat);

    // 3C. Subtle Semi-Transparent Planar Reflector (sky/tree/mountain reflections WITHOUT hiding riverbed!)
    if (!isSoftwareGl && enablePlanarReflections) {
      reflector = new Reflector(lakeGeo, {
        clipBias: 0.004,
        textureWidth: 512,
        textureHeight: 512,
        color: 0x7cb9d1,
      });
      const reflMat = reflector.material as THREE.ShaderMaterial;
      if (reflMat && typeof reflMat.fragmentShader === 'string') {
        reflMat.transparent = true;
        reflMat.depthWrite = false;
        reflMat.fragmentShader = reflMat.fragmentShader.replace(
          'gl_FragColor = vec4( blendOverlay( base.rgb, color ), 1.0 );',
          'gl_FragColor = vec4( mix( base.rgb, color, 0.25 ), 0.30 );'
        );
        reflMat.needsUpdate = true;
      }
      reflector.rotation.x = -Math.PI / 2;
      reflector.position.set(lakeCenter.x, lakeY + 0.01, lakeCenter.y);
      reflector.renderOrder = 1;
      group.add(reflector);
    }

    // 3D. Tessellated 3D Flowing Water Surface with Live Car Wake Waves, V-Crests, Troughs & Foam!
    const wSegs = isSoftwareGl ? 36 : 56;
    const waterGeo = new THREE.PlaneGeometry(lakeRadiusX * 2.0, lakeRadiusZ * 2.0, wSegs, wSegs);
    waterGeo.rotateX(-Math.PI / 2);

    const fallbackWakeData = new Uint8Array([0, 0, 0, 0]);
    const fallbackWakeTex = new THREE.DataTexture(fallbackWakeData, 1, 1, THREE.RGBAFormat);
    fallbackWakeTex.needsUpdate = true;
    disposables.push(fallbackWakeTex);

    waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: sharedWaterTime,
        uSunDir: { value: new THREE.Vector3(0.45, 0.56, -0.68).normalize() },
        uSunColor: { value: new THREE.Color('#fff2d4') },
        uSkyColor: { value: new THREE.Color('#86c8f2') },
        uHasReflector: { value: reflector ? 1.0 : 0.0 },
        uWakeMap: wakeUniforms ? wakeUniforms.uWakeMap : { value: fallbackWakeTex },
        uWakeOrigin: wakeUniforms ? wakeUniforms.uWakeOrigin : { value: new THREE.Vector2(0, 0) },
        uWakeSize: wakeUniforms ? wakeUniforms.uWakeSize : { value: new THREE.Vector2(1, 1) },
        uWakeTexel: wakeUniforms ? wakeUniforms.uWakeTexel : { value: new THREE.Vector2(1, 1) },
        uHasWake: { value: wakeUniforms ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uWakeMap;
        uniform vec2 uWakeOrigin;
        uniform vec2 uWakeSize;
        uniform float uHasWake;
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;
        varying vec2 vWakeUv;
        void main() {
          vLocalUv = uv - 0.5;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vec2 wUv = (wp.xz - uWakeOrigin) / uWakeSize;
          vWakeUv = wUv;
          // Ambient river swell
          float swell = sin(wp.x * 0.09 + uTime * 1.4) * cos(wp.z * 0.08 - uTime * 1.05) * 0.032;
          // Real 3D car wake wave ridges & hull displacement trough!
          float wakeDisp = 0.0;
          if (uHasWake > 0.5 && wUv.x > 0.0 && wUv.x < 1.0 && wUv.y > 0.0 && wUv.y < 1.0) {
            vec4 wk = texture2D(uWakeMap, wUv);
            wakeDisp = wk.g * 0.28 - wk.r * 0.16;
          }
          wp.y += swell + wakeDisp;
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform float uHasReflector;
        uniform sampler2D uWakeMap;
        uniform vec2 uWakeTexel;
        uniform float uHasWake;
        varying vec3 vWorldPos;
        varying vec2 vLocalUv;
        varying vec2 vWakeUv;

        float hash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float wnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x),
            mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float waveHeight(vec2 p, float t) {
          vec2 p1 = p * 0.24 + vec2(t * 0.42, t * 0.16);
          vec2 p2 = p * 0.41 + vec2(-t * 0.26, t * 0.34);
          vec2 p3 = p * 0.85 + vec2(t * 0.18, -t * 0.52);
          float w = wnoise(p1) * 0.52 + wnoise(p2) * 0.33 + wnoise(p3) * 0.15;
          w += sin(p.x * 0.55 + p.y * 0.22 + t * 2.1) * 0.10;
          return w;
        }

        void main() {
          float rDist = length(vLocalUv * 2.0);
          if (rDist > 0.995) discard;

          vec2 wp = vWorldPos.xz;
          float eps = 0.22;
          float hC = waveHeight(wp, uTime);
          float hX = waveHeight(wp + vec2(eps, 0.0), uTime);
          float hZ = waveHeight(wp + vec2(0.0, eps), uTime);
          float nx = (hC - hX) * 2.15;
          float nz = (hC - hZ) * 2.15;

          // Live car wake: sample gradient from Wave/Trough/Foam texture
          vec4 wk = vec4(0.0);
          float wakeFoam = 0.0;
          float wakeSplash = 0.0;
          if (uHasWake > 0.5 && vWakeUv.x > 0.01 && vWakeUv.x < 0.99 && vWakeUv.y > 0.01 && vWakeUv.y < 0.99) {
            wk = texture2D(uWakeMap, vWakeUv);
            float hL = texture2D(uWakeMap, vWakeUv - vec2(uWakeTexel.x, 0.0)).g - texture2D(uWakeMap, vWakeUv - vec2(uWakeTexel.x, 0.0)).r * 0.7;
            float hR = texture2D(uWakeMap, vWakeUv + vec2(uWakeTexel.x, 0.0)).g - texture2D(uWakeMap, vWakeUv + vec2(uWakeTexel.x, 0.0)).r * 0.7;
            float hD = texture2D(uWakeMap, vWakeUv - vec2(0.0, uWakeTexel.y)).g - texture2D(uWakeMap, vWakeUv - vec2(0.0, uWakeTexel.y)).r * 0.7;
            float hU = texture2D(uWakeMap, vWakeUv + vec2(0.0, uWakeTexel.y)).g - texture2D(uWakeMap, vWakeUv + vec2(0.0, uWakeTexel.y)).r * 0.7;
            nx += (hL - hR) * 5.6;
            nz += (hD - hU) * 5.6;
            // Concentric ripple shimmer inside splash energy
            float rippleRing = sin((wk.g + wk.a) * 26.0 - uTime * 9.5) * 0.5 + 0.5;
            nx += (rippleRing - 0.5) * wk.a * 0.65;
            wakeSplash = wk.a * rippleRing;
            // Churning lacy white foam trail textured with river noise
            float foamTex = wnoise(wp * 1.65 - vec2(uTime * 0.45, uTime * 0.2));
            wakeFoam = smoothstep(0.14, 0.72, wk.b * (0.65 + foamTex * 0.75) + wakeSplash * 0.42);
          }

          vec3 N = normalize(vec3(nx, 1.0, nz));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);
          float ndv = max(0.0, dot(N, V));
          float fresnel = 0.06 + 0.94 * pow(1.0 - ndv, 3.8);

          // Real depth-based color absorption so shallow banks stay crystal clear revealing the riverbed!
          float shoreDepth = smoothstep(0.98, 0.42, rDist);
          vec3 shallowTint = vec3(0.10, 0.54, 0.55);
          vec3 deepTint = vec3(0.03, 0.21, 0.34);
          vec3 waterBody = mix(shallowTint, deepTint, shoreDepth);

          vec3 R = reflect(-V, N);
          vec3 reflSky = mix(uSkyColor * 0.68, uSkyColor * 1.18, clamp(R.y * 1.6, 0.0, 1.0));
          vec3 col = mix(waterBody, reflSky, fresnel * 0.72);

          // Dancing sun specular glints across natural waves & car V-wake ridges!
          float specBroad = pow(max(0.0, dot(R, L)), 38.0) * 0.52;
          float specSharp = pow(max(0.0, dot(R, L)), 180.0) * 2.35;
          col += uSunColor * (specBroad + specSharp);

          // Lapping white shoreline foam + flowing current streaks + CAR WAKE FOAM!
          float foamNoise = wnoise(wp * 0.65 + vec2(uTime * 0.35, -uTime * 0.22));
          float shoreWave = sin(rDist * 28.0 - uTime * 2.8 + foamNoise * 3.2) * 0.5 + 0.5;
          float shoreBand = smoothstep(0.85, 0.96, rDist) * (0.45 + 0.55 * shoreWave);
          float foamEdge = smoothstep(0.92, 0.99, rDist + (foamNoise - 0.5) * 0.07);
          float riverStreaks = smoothstep(0.77, 0.92, hC) * 0.14 * (1.0 - shoreDepth * 0.4);
          float foam = clamp(shoreBand * 0.45 + foamEdge * 0.70 + riverStreaks + wakeFoam * 0.95, 0.0, 0.98);
          col = mix(col, vec3(0.93, 0.98, 1.0), foam);

          // Crystal clear shallow alpha (shows real pebbled riverbed & 3D rocks right through the water!)
          // gradually deepens towards sapphire in the center & turns crisp opaque inside churning wake foam!
          float depthAlpha = mix(0.24, 0.68, shoreDepth);
          float reflAdjust = uHasReflector > 0.5 ? 0.88 : 1.08;
          float baseAlpha = clamp((depthAlpha + fresnel * 0.34) * reflAdjust, 0.18, 0.82);
          float edgeFade = smoothstep(0.995, 0.95, rDist);
          float alpha = clamp(max(baseAlpha, foam * 0.92) * edgeFade, 0.0, 0.98);

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.set(lakeCenter.x, lakeY + 0.03, lakeCenter.y);
    waterMesh.renderOrder = 2;
    group.add(waterMesh);
    disposables.push(waterGeo, waterMat);
  } else {
    if (!isSoftwareGl && enablePlanarReflections) {
      reflector = new Reflector(lakeGeo, {
        clipBias: 0.004,
        textureWidth: 512,
        textureHeight: 512,
        color: 0x9ec0de,
      });
      reflector.rotation.x = -Math.PI / 2;
      reflector.position.set(lakeCenter.x, lakeY, lakeCenter.y);
      group.add(reflector);
    } else {
      // Fallback glossy mirror ice surface (keeps exact scene layout & reflections on software WebGL)
      const fallbackGeo = lakeGeo.clone();
      fallbackGeo.rotateX(-Math.PI / 2);
      const fallbackMat = new THREE.MeshPhysicalMaterial({
        color: 0x8bb4d6,
        metalness: 0.65,
        roughness: 0.09,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        normalMap: iceTex?.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        envMapIntensity: 1.35,
      });
      const fallbackMesh = new THREE.Mesh(fallbackGeo, fallbackMat);
      fallbackMesh.position.set(lakeCenter.x, lakeY, lakeCenter.y);
      fallbackMesh.receiveShadow = true;
      group.add(fallbackMesh);
      disposables.push(fallbackGeo, fallbackMat);
    }

    // Translucent frosted ice crack overlay directly over the planar reflector (+0.03 Y to prevent Z-fight)
    const iceOverlayGeo = new THREE.CircleGeometry(1, 48);
    iceOverlayGeo.scale(lakeRadiusX * 0.98, lakeRadiusZ * 0.98, 1);
    iceOverlayGeo.rotateX(-Math.PI / 2);
    const iceOverlayMat = new THREE.MeshStandardMaterial({
      color: 0xdff0ff,
      map: iceTex?.crackMap,
      normalMap: iceTex?.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: iceTex?.roughnessMap,
      roughness: 0.32,
      metalness: 0.12,
      transparent: true,
      opacity: reflector ? 0.36 : 0.25,
      depthWrite: false,
    });
    iceOverlay = new THREE.Mesh(iceOverlayGeo, iceOverlayMat);
    iceOverlay.position.set(lakeCenter.x, lakeY + 0.03, lakeCenter.y);
    if (deformUniforms) {
      // Crisp stud-scratch lines etched directly onto the frozen reflective fjord lake
      iceOverlayMat.customProgramCacheKey = () => 'lake-ice-scratches-v1';
      iceOverlayMat.onBeforeCompile = (shader) => {
        shader.uniforms.uSnowDeformMap = deformUniforms.uSnowDeformMap;
        shader.uniforms.uSnowDeformOrigin = deformUniforms.uSnowDeformOrigin;
        shader.uniforms.uSnowDeformSize = deformUniforms.uSnowDeformSize;
        shader.vertexShader =
          `varying vec3 vIceWorldPos;\n` +
          shader.vertexShader.replace(
            '#include <worldpos_vertex>',
            `
            #include <worldpos_vertex>
            vIceWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            `
          );
        shader.fragmentShader =
          `uniform sampler2D uSnowDeformMap;\n` +
          `uniform vec2 uSnowDeformOrigin;\n` +
          `uniform float uSnowDeformSize;\n` +
          `varying vec3 vIceWorldPos;\n` +
          shader.fragmentShader.replace(
            '#include <color_fragment>',
            `
            #include <color_fragment>
            vec2 _iceUv = (vIceWorldPos.xz - uSnowDeformOrigin) / uSnowDeformSize;
            float _iceEdge = min(min(_iceUv.x, 1.0 - _iceUv.x), min(_iceUv.y, 1.0 - _iceUv.y));
            float _iceMask = smoothstep(0.0, 0.08, _iceEdge);
            if (_iceMask > 0.001) {
              float _iceScratch = texture2D(uSnowDeformMap, _iceUv).a * _iceMask;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.97, 1.0), _iceScratch * 0.85);
              diffuseColor.a = max(diffuseColor.a, _iceScratch * 0.62);
            }
            `
          );
      };
    }
    iceOverlay.receiveShadow = true;
    group.add(iceOverlay);
    disposables.push(iceOverlayGeo, iceOverlayMat);
  }
  disposables.push(lakeGeo);

  // 4. Start/Finish Steel Truss Arch & Checkpoints
  const startSample = samples[0];
  const archGroup = new THREE.Group();
  const archAngle = Math.atan2(startSample.tx, startSample.tz);
  archGroup.position.set(startSample.x, startSample.y, startSample.z);
  archGroup.rotation.y = archAngle;

  const trussMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.42,
    metalness: 0.78,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    roughness: 0.35,
    metalness: 0.3,
  });
  const bannerTex = createBannerTexture(
    isSummer ? 'VALE VERDE RALLY' : stageId === 'glacier_pass' ? 'PASSO DO GLACIAR' : 'NORDKAPP RALLY'
  );
  const bannerMat = new THREE.MeshStandardMaterial({
    map: bannerTex,
    roughness: 0.55,
    metalness: 0.05,
  });
  const pillarSpan = roadWidth * 0.62;
  const pillarGeo = new THREE.BoxGeometry(0.45, 6.4, 0.45);
  const leftPillar = new THREE.Mesh(pillarGeo, trussMat);
  leftPillar.position.set(-pillarSpan, 3.1, 0);
  leftPillar.castShadow = true;
  const rightPillar = new THREE.Mesh(pillarGeo, trussMat);
  rightPillar.position.set(pillarSpan, 3.1, 0);
  rightPillar.castShadow = true;

  // Rear support legs for realistic steel truss A-frame silhouette
  const rearLegGeo = new THREE.BoxGeometry(0.28, 6.6, 0.28);
  const braceL = new THREE.Mesh(rearLegGeo, trussMat);
  braceL.position.set(-pillarSpan, 3.0, -1.15);
  braceL.rotation.x = 0.28;
  const braceR = new THREE.Mesh(rearLegGeo, trussMat);
  braceR.position.set(pillarSpan, 3.0, -1.15);
  braceR.rotation.x = 0.28;

  // Top & lower gantry rails framing the rally banner
  const railGeo = new THREE.BoxGeometry(pillarSpan * 2 + 1.4, 0.22, 0.85);
  const topRail = new THREE.Mesh(railGeo, trussMat);
  topRail.position.set(0, 6.5, 0);
  const botRail = new THREE.Mesh(railGeo, trussMat);
  botRail.position.set(0, 5.02, 0);

  const crossbarGeo = new THREE.BoxGeometry(pillarSpan * 2 + 1.1, 1.32, 0.62);
  const crossbar = new THREE.Mesh(crossbarGeo, bannerMat);
  crossbar.position.set(0, 5.76, 0);
  crossbar.castShadow = true;

  const beaconGeo = new THREE.BoxGeometry(0.38, 0.22, 0.22);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.8,
  });
  for (let b = -2; b <= 2; b++) {
    const lamp = new THREE.Mesh(beaconGeo, beaconMat);
    lamp.position.set(b * 2.2, 6.72, 0.15);
    archGroup.add(lamp);
  }
  const footGeo = new THREE.BoxGeometry(1.15, 0.55, 2.2);
  const footL = new THREE.Mesh(footGeo, accentMat);
  footL.position.set(-pillarSpan, 0.24, -0.42);
  const footR = new THREE.Mesh(footGeo, accentMat);
  footR.position.set(pillarSpan, 0.24, -0.42);

  archGroup.add(leftPillar, rightPillar, braceL, braceR, topRail, botRail, crossbar, footL, footR);
  if (!isSummer) {
    // Subtle snow cap resting on top of the truss rail (winter stages only)
    const archSnowGeo = new THREE.BoxGeometry(pillarSpan * 2 + 1.3, 0.18, 0.72);
    const archSnowMat = new THREE.MeshStandardMaterial({ color: 0xeaf4ff, roughness: 0.92 });
    const archSnow = new THREE.Mesh(archSnowGeo, archSnowMat);
    archSnow.position.set(0, 6.66, 0);
    archGroup.add(archSnow);
    disposables.push(archSnowGeo, archSnowMat);
  }
  group.add(archGroup);
  disposables.push(trussMat, accentMat, bannerTex, bannerMat, pillarGeo, rearLegGeo, railGeo, crossbarGeo, beaconGeo, beaconMat, footGeo);

  // Checkpoints (6 evenly spaced around loop)
  const checkpoints: Array<{ sampleIndex: number; pos: THREE.Vector3; dir: THREE.Vector3 }> = [];
  const cpCount = 6;
  const cpPoleGeo = new THREE.CylinderGeometry(0.11, 0.14, 3.6, 6);
  const cpFlagGeo = new THREE.BoxGeometry(0.95, 0.55, 0.06);
  const cpMat = new THREE.MeshStandardMaterial({
    color: 0xea580c,
    emissive: 0xc2410c,
    emissiveIntensity: 0.35,
    roughness: 0.5,
  });
  const cpPoleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45, metalness: 0.2 });

  for (let c = 1; c < cpCount; c++) {
    const sIdx = Math.floor((c / cpCount) * sampleCount);
    const s = samples[sIdx];
    checkpoints.push({
      sampleIndex: sIdx,
      pos: new THREE.Vector3(s.x, s.y, s.z),
      dir: new THREE.Vector3(s.tx, 0, s.tz).normalize(),
    });
    const cpGroup = new THREE.Group();
    cpGroup.position.set(s.x, s.y, s.z);
    cpGroup.rotation.y = Math.atan2(s.tx, s.tz);
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(cpPoleGeo, cpPoleMat);
      pole.position.set(side * (s.width * 0.56), 1.8, 0);
      pole.castShadow = true;
      const flag = new THREE.Mesh(cpFlagGeo, cpMat);
      flag.position.set(side * (s.width * 0.56 + 0.45), 3.1, 0);
      cpGroup.add(pole, flag);
    }
    group.add(cpGroup);
  }
  disposables.push(cpPoleGeo, cpFlagGeo, cpMat, cpPoleMat);

  // Define cabin locations upfront so trees, shrubs, boulders & signs never clip into cabins
  const cabinDefs =
    stageId === 'summer_valley'
      ? [
          { x: -32, z: -28, yaw: 0.45 },
          { x: 18, z: -86, yaw: -0.58 },
          { x: -135, z: -175, yaw: 0.85 },
        ]
      : stageId === 'tromso_fjord'
        ? [
            { x: -24, z: -26, yaw: 0.55 },
            { x: 26, z: -72, yaw: -0.65 },
            { x: -145, z: -185, yaw: 0.9 },
          ]
        : [
            { x: -24, z: -28, yaw: 0.7 },
            { x: 30, z: -96, yaw: -0.8 },
            { x: 190, z: -145, yaw: -1.1 },
          ];

  const isNearCabin = (x: number, z: number, minD: number) => {
    const minD2 = minD * minD;
    for (let i = 0; i < cabinDefs.length; i++) {
      const dx = x - cabinDefs[i].x;
      const dz = z - cabinDefs[i].z;
      if (dx * dx + dz * dz < minD2) return true;
    }
    return false;
  };
  const isNearStartOrCheckpoint = (x: number, z: number, startMin: number, cpMin: number) => {
    const ds = Math.hypot(x - startSample.x, z - startSample.z);
    if (ds < startMin) return true;
    for (let c = 0; c < checkpoints.length; c++) {
      const cp = checkpoints[c].pos;
      const dx = x - cp.x;
      const dz = z - cp.z;
      if (dx * dx + dz * dz < cpMin * cpMin) return true;
    }
    return false;
  };

  // 5. Road-edge snow-depth marker poles (instanced) + Chevron turn signs with grounded steel posts
  const colliders: TrackCollider[] = [];
  const markerPositions: THREE.Matrix4[] = [];
  const chevronPositions: THREE.Matrix4[] = [];
  const _mat = new THREE.Matrix4();
  const _quat = new THREE.Quaternion();
  const _pos = new THREE.Vector3();
  const _scale = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < sampleCount; i += 4) {
    const s = samples[i];
    // Skip poles right inside start/finish arch or checkpoint flags
    if (!isNearStartOrCheckpoint(s.x, s.z, 11.5, 6.2)) {
      for (const side of [-1, 1]) {
        const px = s.x + s.rx * side * (s.width * 0.56);
        const pz = s.z + s.rz * side * (s.width * 0.56);
        _pos.set(px, s.y + 0.54, pz);
        _quat.setFromEuler(new THREE.Euler(0, 0, side * 0.04));
        _mat.compose(_pos, _quat, _scale);
        markerPositions.push(_mat.clone());
      }
    }

    // Chevron signs cleanly outside sharp turns with grounded post
    if (Math.abs(s.curvature) > 0.16 && i % 10 === 0 && !isNearStartOrCheckpoint(s.x, s.z, 14, 7.5)) {
      const outside = s.curvature > 0 ? -1 : 1;
      const cx = s.x + s.rx * outside * (s.width * 0.69);
      const cz = s.z + s.rz * outside * (s.width * 0.69);
      if (isNearCabin(cx, cz, 8.5)) continue;
      const cy = getTerrainHeight(cx, cz);
      const yaw = Math.atan2(-s.tx, -s.tz) + (s.curvature > 0 ? 0.32 : -0.32);
      _pos.set(cx, Math.max(cy, s.y - 0.15) + 0.0, cz);
      _quat.setFromAxisAngle(up, yaw);
      _mat.compose(_pos, _quat, _scale);
      chevronPositions.push(_mat.clone());
    }
  }

  const poleGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.45, 6);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xe11d48,
    emissive: 0x881337,
    emissiveIntensity: 0.25,
    roughness: 0.4,
  });
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, markerPositions.length);
  markerPositions.forEach((m, idx) => poleInst.setMatrixAt(idx, m));
  poleInst.instanceMatrix.needsUpdate = true;
  poleInst.computeBoundingSphere();
  group.add(poleInst);
  disposables.push(poleGeo, poleMat);

  if (chevronPositions.length > 0) {
    const chevTex = createChevronSignTexture();
    const chevBoardGeo = new THREE.BoxGeometry(1.5, 0.72, 0.08);
    chevBoardGeo.translate(0, 1.65, 0);
    const chevMat = new THREE.MeshStandardMaterial({
      map: chevTex,
      roughness: 0.35,
      metalness: 0.25,
    });
    const chevPostGeo = new THREE.CylinderGeometry(0.055, 0.07, 2.05, 6);
    chevPostGeo.translate(0, 0.85, -0.02);
    const chevPostMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.52,
      metalness: 0.7,
    });
    const chevInst = new THREE.InstancedMesh(chevBoardGeo, chevMat, chevronPositions.length);
    const chevPostInst = new THREE.InstancedMesh(chevPostGeo, chevPostMat, chevronPositions.length);
    chevInst.castShadow = true;
    chevPostInst.castShadow = true;
    chevronPositions.forEach((m, idx) => {
      chevInst.setMatrixAt(idx, m);
      chevPostInst.setMatrixAt(idx, m);
    });
    chevInst.instanceMatrix.needsUpdate = true;
    chevPostInst.instanceMatrix.needsUpdate = true;
    chevInst.computeBoundingSphere();
    chevPostInst.computeBoundingSphere();
    group.add(chevInst, chevPostInst);
    disposables.push(chevTex, chevBoardGeo, chevMat, chevPostGeo, chevPostMat);
  }

  // 6. Upgraded Layered Nordic Spruce Pine Trees (6 drooping star-lobed branch tiers + snow caps + bark trunk)
  const treeCoords: Array<{ x: number; y: number; z: number; scale: number; yaw: number }> = [];
  let rng = isSummer ? 7351 : stageId === 'glacier_pass' ? 9137 : 4219;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  let attempts = 0;
  while (treeCoords.length < 185 && attempts < 2600) {
    attempts++;
    const x = (rand() - 0.5) * 485 + 42;
    const z = (rand() - 0.5) * 485;
    if (isNearCabin(x, z, 11.5)) continue;
    if (isNearStartOrCheckpoint(x, z, 14, 7.5)) continue;

    const n = findNearestSample(x, z);
    if (n.dist < roadWidth * 0.85 + 4.2) continue;

    // Keep trees out of frozen lake shoreline
    const lx = (x - lakeCenter.x) / lakeRadiusX;
    const lz = (z - lakeCenter.y) / lakeRadiusZ;
    if (lx * lx + lz * lz < 1.18) continue;

    // Enforce natural forest spacing so canopies never merge/clip awkwardly
    let tooClose = false;
    for (let t = 0; t < treeCoords.length; t++) {
      const dx = x - treeCoords[t].x;
      const dz = z - treeCoords[t].z;
      if (dx * dx + dz * dz < 7.2 * 7.2) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const y = getTerrainHeight(x, z);
    if (y > 46 || y < lakeY + 0.55) continue;

    const scale = 0.78 + rand() * 0.90;
    treeCoords.push({ x, y, z, scale, yaw: rand() * Math.PI * 2 });
    if (Math.hypot(x, z) < 220) {
      colliders.push({ x, z, radius: 0.72 * scale, kind: 'tree' });
    }
  }

  // Tapered bark trunk with subtle root flare
  const trunkGeo = new THREE.CylinderGeometry(0.11, 0.36, 7.6, 7);
  trunkGeo.translate(0, 3.65, 0);
  const trunkMat = new THREE.MeshStandardMaterial({
    map: barkTex.map,
    normalMap: barkTex.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.94,
    metalness: 0.02,
  });

  // Sculpt organic drooping pine bough tier (alternating branch lobes curving softly downward under snow weight)
  const buildSpruceTier = (
    radius: number,
    height: number,
    yCenter: number,
    radialSegs: number,
    lobes: number,
    twist: number
  ): THREE.BufferGeometry => {
    const g = new THREE.ConeGeometry(radius, height, radialSegs, 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const r = Math.hypot(x, z);
      if (r > 0.04) {
        const ang = Math.atan2(z, x) + twist;
        // Star-like protruding bough tips + organic variation
        const lobeWave = Math.cos(ang * lobes) * 0.5 + 0.5;
        const subWave = Math.sin(ang * (lobes + 2) + yCenter) * 0.5 + 0.5;
        const stretch = 0.72 + lobeWave * 0.42 + (subWave - 0.5) * 0.12;
        const nx = x * stretch;
        const nz = z * stretch;
        // Droop heavy branch tips downward slightly under snow load
        const droop = (r / Math.max(0.1, radius)) * (0.36 + lobeWave * 0.28);
        p.setXYZ(i, nx, y - droop, nz);
      }
    }
    g.translate(0, yCenter, 0);
    g.computeVertexNormals();
    return g;
  };

  const mergeSpruceTiers = (geos: THREE.BufferGeometry[]) => {
    let totalVerts = 0;
    let totalIdx = 0;
    for (const g of geos) {
      totalVerts += g.attributes.position.count;
      totalIdx += g.index ? g.index.count : g.attributes.position.count;
    }
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const col = new Float32Array(totalVerts * 3);
    const idx = new Uint32Array(totalIdx);
    let vOff = 0;
    let iOff = 0;
    for (const g of geos) {
      const pAttr = g.attributes.position as THREE.BufferAttribute;
      const nAttr = g.attributes.normal as THREE.BufferAttribute;
      const uvAttr = g.attributes.uv as THREE.BufferAttribute;
      pos.set(pAttr.array as Float32Array, vOff * 3);
      norm.set(nAttr.array as Float32Array, vOff * 3);
      uv.set(uvAttr.array as Float32Array, vOff * 2);
      for (let k = 0; k < pAttr.count; k++) {
        const ny = nAttr.getY(k);
        const vy = pAttr.getY(k);
        if (isSummer) {
          // Lush sunlit summer spruce/fir foliage: deep forest green undersides -> vibrant emerald tips (zero snow!)
          const sunLit = smoothstep(-0.35, 0.75, ny);
          const heightWarm = smoothstep(2.6, 8.8, vy) * 0.25;
          const underAO = smoothstep(-0.6, 0.25, ny) * 0.42 + 0.58;
          col[(vOff + k) * 3] = THREE.MathUtils.lerp(0.09, 0.22 + heightWarm * 0.16, sunLit) * underAO;
          col[(vOff + k) * 3 + 1] = THREE.MathUtils.lerp(0.24, 0.48 + heightWarm * 0.14, sunLit) * underAO;
          col[(vOff + k) * 3 + 2] = THREE.MathUtils.lerp(0.11, 0.16, sunLit) * underAO;
        } else {
          // Deep Nordic spruce green on undersides -> thick bright snow pillows on upward-facing boughs!
          const heightSnowBoost = smoothstep(3.0, 9.2, vy) * 0.14;
          const snow = smoothstep(0.14 - heightSnowBoost, 0.48 - heightSnowBoost, ny);
          const underAO = smoothstep(-0.6, 0.25, ny) * 0.45 + 0.55;
          const pineR = 0.08 * underAO;
          const pineG = 0.21 * underAO;
          const pineB = 0.15 * underAO;
          col[(vOff + k) * 3] = THREE.MathUtils.lerp(pineR, 0.90, snow);
          col[(vOff + k) * 3 + 1] = THREE.MathUtils.lerp(pineG, 0.94, snow);
          col[(vOff + k) * 3 + 2] = THREE.MathUtils.lerp(pineB, 0.99, snow);
        }
      }
      if (g.index) {
        const ia = g.index.array;
        for (let k = 0; k < ia.length; k++) idx[iOff + k] = ia[k] + vOff;
        iOff += ia.length;
      }
      vOff += pAttr.count;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
    merged.setIndex(new THREE.BufferAttribute(idx, 1));
    return merged;
  };

  const canopyGeo = mergeSpruceTiers([
    buildSpruceTier(2.85, 2.5, 2.6, 12, 6, 0.0),
    buildSpruceTier(2.45, 2.35, 3.85, 12, 6, 0.52),
    buildSpruceTier(2.02, 2.2, 5.05, 10, 5, 1.15),
    buildSpruceTier(1.58, 2.05, 6.2, 10, 5, 0.3),
    buildSpruceTier(1.12, 1.85, 7.3, 9, 5, 0.9),
    buildSpruceTier(0.68, 1.65, 8.35, 8, 4, 0.4),
  ]);

  const canopyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    normalMap: pineNeedleNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.90,
    metalness: 0.02,
  });

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCoords.length);
  const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, treeCoords.length);
  canopyInst.castShadow = true;
  canopyInst.receiveShadow = true;
  trunkInst.castShadow = true;

  const tintColor = new THREE.Color();
  treeCoords.forEach((tr, idx) => {
    _pos.set(tr.x, tr.y - 0.25, tr.z);
    _quat.setFromEuler(new THREE.Euler((rand() - 0.5) * 0.05, tr.yaw, (rand() - 0.5) * 0.05));
    _scale.set(tr.scale, tr.scale * (0.86 + (idx % 5) * 0.06), tr.scale);
    _mat.compose(_pos, _quat, _scale);
    trunkInst.setMatrixAt(idx, _mat);
    canopyInst.setMatrixAt(idx, _mat);
    const v = 0.86 + (idx % 7) * 0.035;
    tintColor.setRGB(v * 0.97, v, v * 1.03);
    canopyInst.setColorAt(idx, tintColor);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  canopyInst.instanceMatrix.needsUpdate = true;
  if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  canopyInst.computeBoundingSphere();
  group.add(trunkInst, canopyInst);
  disposables.push(trunkGeo, trunkMat, canopyGeo, canopyMat);

  // 7. Instanced Snow-Dusted Alpine Shrubs / Bushes framing road shoulders (clear of fences, signs & cabins)
  const shrubCoords: Array<{ x: number; y: number; z: number; s: number; yaw: number }> = [];
  for (let i = 0; i < sampleCount; i += 6) {
    if (rand() > 0.48) continue;
    const s = samples[i];
    if (isNearStartOrCheckpoint(s.x, s.z, 13, 7)) continue;
    const side = rand() < 0.5 ? -1 : 1;
    const dist = s.width * 0.74 + 1.8 + rand() * 4.8;
    const sx = s.x + s.rx * side * dist;
    const sz = s.z + s.rz * side * dist;
    if (isNearCabin(sx, sz, 8.2)) continue;
    const lx = (sx - lakeCenter.x) / lakeRadiusX;
    const lz = (sz - lakeCenter.y) / lakeRadiusZ;
    if (lx * lx + lz * lz < 1.08) continue;
    let overlapsTree = false;
    for (let t = 0; t < treeCoords.length; t++) {
      const dx = sx - treeCoords[t].x;
      const dz = sz - treeCoords[t].z;
      if (dx * dx + dz * dz < 3.6 * 3.6) {
        overlapsTree = true;
        break;
      }
    }
    if (overlapsTree) continue;
    const sy = getTerrainHeight(sx, sz);
    shrubCoords.push({ x: sx, y: sy, z: sz, s: 0.65 + rand() * 0.6, yaw: rand() * Math.PI * 2 });
  }
  if (shrubCoords.length > 0) {
    const shrubGeo = new THREE.DodecahedronGeometry(0.68, 1);
    const sp = shrubGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      const vx = sp.getX(i), vy = sp.getY(i), vz = sp.getZ(i);
      const disp = 0.72 + fbm2D(vx * 2.1, vz * 2.1 + vy, 2) * 0.45;
      sp.setXYZ(i, vx * disp * 1.25, vy * disp * 0.72, vz * disp * 1.25);
    }
    shrubGeo.computeVertexNormals();
    const sn = shrubGeo.attributes.normal as THREE.BufferAttribute;
    const sCol = new Float32Array(sp.count * 3);
    for (let i = 0; i < sp.count; i++) {
      if (isSummer) {
        const sun = smoothstep(-0.2, 0.72, sn.getY(i));
        sCol[i * 3] = THREE.MathUtils.lerp(0.14, 0.28, sun);
        sCol[i * 3 + 1] = THREE.MathUtils.lerp(0.28, 0.48, sun);
        sCol[i * 3 + 2] = THREE.MathUtils.lerp(0.10, 0.16, sun);
      } else {
        const snow = smoothstep(0.18, 0.58, sn.getY(i));
        sCol[i * 3] = THREE.MathUtils.lerp(0.16, 0.90, snow);
        sCol[i * 3 + 1] = THREE.MathUtils.lerp(0.24, 0.94, snow);
        sCol[i * 3 + 2] = THREE.MathUtils.lerp(0.18, 0.98, snow);
      }
    }
    shrubGeo.setAttribute('color', new THREE.BufferAttribute(sCol, 3));
    const shrubMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      normalMap: pineNeedleNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.92,
    });
    const shrubInst = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubCoords.length);
    shrubInst.castShadow = false;
    shrubInst.receiveShadow = true;
    shrubCoords.forEach((sh, idx) => {
      _pos.set(sh.x, sh.y + sh.s * 0.16, sh.z);
      _quat.setFromAxisAngle(up, sh.yaw);
      _scale.set(sh.s, sh.s * 0.85, sh.s);
      _mat.compose(_pos, _quat, _scale);
      shrubInst.setMatrixAt(idx, _mat);
    });
    shrubInst.instanceMatrix.needsUpdate = true;
    shrubInst.computeBoundingSphere();
    group.add(shrubInst);
    disposables.push(shrubGeo, shrubMat);
  }

  // 8. Instanced Wooden Nordic Guardrail Fences aligned cleanly to slope & sunk into snow
  const fenceMatrices: THREE.Matrix4[] = [];
  const fDir = new THREE.Vector3();
  const fUp = new THREE.Vector3();
  const fRight = new THREE.Vector3();
  const fBasis = new THREE.Matrix4();
  for (let i = 0; i < sampleCount; i += 2) {
    const s = samples[i];
    if (Math.abs(s.curvature) < 0.10 && !s.isIce) continue;
    if (isNearStartOrCheckpoint(s.x, s.z, 13, 6.8)) continue;
    const outside = s.curvature >= 0 ? -1 : 1;
    const next = samples[(i + 2) % sampleCount];
    const fx = s.x + s.rx * outside * (s.width * 0.62);
    const fz = s.z + s.rz * outside * (s.width * 0.62);
    const nx = next.x + next.rx * outside * (next.width * 0.62);
    const nz = next.z + next.rz * outside * (next.width * 0.62);
    const segLen = Math.hypot(nx - fx, nz - fz);
    if (segLen > 12 || segLen < 1.2) continue;

    // Sample actual terrain under both fence endpoints so rails follow slopes with grounded posts
    const fy = Math.max(getTerrainHeight(fx, fz), s.y - 0.12);
    const ny = Math.max(getTerrainHeight(nx, nz), next.y - 0.12);
    const midY = (fy + ny) * 0.5 + 0.42;

    fDir.set(nx - fx, ny - fy, nz - fz).normalize();
    fRight.crossVectors(up, fDir).normalize();
    fUp.crossVectors(fDir, fRight).normalize();
    fBasis.makeBasis(fRight, fUp, fDir);
    _quat.setFromRotationMatrix(fBasis);
    _pos.set((fx + nx) * 0.5, midY, (fz + nz) * 0.5);
    _scale.set(1, 1, segLen / 4.0);
    _mat.compose(_pos, _quat, _scale);
    fenceMatrices.push(_mat.clone());

    // Register solid fence colliders so car deflects off guardrails and ruts never paint through them
    colliders.push({ x: fx, z: fz, radius: 0.9, kind: 'fence' });
    colliders.push({ x: (fx + nx) * 0.5, z: (fz + nz) * 0.5, radius: 0.9, kind: 'fence' });
  }

  if (fenceMatrices.length > 0) {
    // Composite wooden fence module (2 rails + 2 posts merged)
    const buildFenceModule = () => {
      const parts = [
        new THREE.BoxGeometry(0.14, 0.14, 4.1).translate(0, 0.30, 0),
        new THREE.BoxGeometry(0.14, 0.14, 4.1).translate(0, -0.04, 0),
        new THREE.BoxGeometry(0.18, 1.05, 0.18).translate(0, -0.05, -1.9),
      ];
      let vTotal = 0, iTotal = 0;
      parts.forEach((p) => { vTotal += p.attributes.position.count; iTotal += p.index!.count; });
      const pos = new Float32Array(vTotal * 3);
      const norm = new Float32Array(vTotal * 3);
      const uv = new Float32Array(vTotal * 2);
      const idx = new Uint32Array(iTotal);
      let vo = 0, io = 0;
      parts.forEach((p) => {
        pos.set(p.attributes.position.array as Float32Array, vo * 3);
        norm.set(p.attributes.normal.array as Float32Array, vo * 3);
        uv.set(p.attributes.uv.array as Float32Array, vo * 2);
        const ia = p.index!.array;
        for (let k = 0; k < ia.length; k++) idx[io + k] = ia[k] + vo;
        io += ia.length;
        vo += p.attributes.position.count;
        p.dispose();
      });
      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
      merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      merged.setIndex(new THREE.BufferAttribute(idx, 1));
      return merged;
    };
    const fenceGeo = buildFenceModule();
    const fenceMat = new THREE.MeshStandardMaterial({
      color: 0x7c5c43,
      map: barkTex.map,
      normalMap: barkTex.normalMap,
      roughness: 0.9,
      metalness: 0.05,
    });
    const fenceInst = new THREE.InstancedMesh(fenceGeo, fenceMat, fenceMatrices.length);
    fenceInst.castShadow = true;
    fenceInst.receiveShadow = true;
    fenceMatrices.forEach((m, i) => fenceInst.setMatrixAt(i, m));
    fenceInst.instanceMatrix.needsUpdate = true;
    fenceInst.computeBoundingSphere();
    group.add(fenceInst);
    disposables.push(fenceGeo, fenceMat);
  }

  // 9. Cozy Scandinavian Timber Rally Cabins with Stone Foundation Plinth (never float on hillsides!)
  const cabinPoints: Array<{ x: number; z: number }> = [];
  const addCabin = (cx: number, cz: number, yaw: number) => {
    const hCenter = getTerrainHeight(cx, cz);
    const h1 = getTerrainHeight(cx - 3.6, cz - 2.8);
    const h2 = getTerrainHeight(cx + 3.6, cz - 2.8);
    const h3 = getTerrainHeight(cx - 3.6, cz + 2.8);
    const h4 = getTerrainHeight(cx + 3.6, cz + 2.8);
    // Sit floor slightly above lowest corner while extending a solid stone foundation deep into slope
    const floorY = Math.max(hCenter, Math.min(h1, h2, h3, h4) + 0.35);
    const cabin = new THREE.Group();
    cabin.position.set(cx, floorY, cz);
    cabin.rotation.y = yaw;

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.94, metalness: 0.04 });
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x5c3e2a,
      map: barkTex.map,
      normalMap: barkTex.normalMap,
      roughness: 0.9,
    });
    const roofSnowMat = new THREE.MeshStandardMaterial({
      color: isSummer ? 0x6b3a2e : 0xe8f2fc,
      roughness: isSummer ? 0.84 : 0.92,
      metalness: 0.02,
    });
    const winMat = new THREE.MeshStandardMaterial({
      color: 0xffd27d,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.5,
      roughness: 0.25,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.72 });

    const foundation = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.6, 5.6), stoneMat);
    foundation.position.y = -1.25;
    foundation.receiveShadow = true;

    const walls = new THREE.Mesh(new THREE.BoxGeometry(6.8, 3.3, 5.2), wallMat);
    walls.position.y = 1.65;
    walls.castShadow = true;
    walls.receiveShadow = true;

    const roofGeo = new THREE.ConeGeometry(5.6, 2.5, 4);
    roofGeo.rotateY(Math.PI / 4);
    roofGeo.scale(1.18, 1, 0.92);
    const roof = new THREE.Mesh(roofGeo, roofSnowMat);
    roof.position.y = 4.42;
    roof.castShadow = true;
    roof.receiveShadow = true;

    const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.4, 0.8), darkMat);
    chimney.position.set(1.9, 4.9, -1.0);
    chimney.castShadow = true;

    const winGeo = new THREE.BoxGeometry(1.15, 0.95, 0.12);
    const winL = new THREE.Mesh(winGeo, winMat);
    winL.position.set(-1.6, 1.85, 2.62);
    const winR = new THREE.Mesh(winGeo, winMat);
    winR.position.set(1.6, 1.85, 2.62);
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.1, 0.14), darkMat);
    door.position.set(0, 1.05, 2.62);

    cabin.add(foundation, walls, roof, chimney, winL, winR, door);
    group.add(cabin);
    cabinPoints.push({ x: cx, z: cz });
    colliders.push({ x: cx, z: cz, radius: 4.1, kind: 'cabin' });
    disposables.push(
      stoneMat, wallMat, roofSnowMat, winMat, darkMat,
      foundation.geometry, walls.geometry, roofGeo, chimney.geometry, winGeo, door.geometry
    );
  };

  for (let i = 0; i < cabinDefs.length; i++) {
    addCabin(cabinDefs[i].x, cabinDefs[i].z, cabinDefs[i].yaw);
  }

  // 10. Upgraded Stratified Alpine Granite Boulders with Normal/Roughness/AO & Snow Caps
  const rockGeo = new THREE.IcosahedronGeometry(1.65, 2);
  const rPos = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i);
    const y = rPos.getY(i);
    const z = rPos.getZ(i);
    const ridge = ridged2D(x * 0.85 + z * 0.4, y * 0.85 - z * 0.5, 2);
    const d = 0.72 + 0.48 * ridge;
    // Slightly flatten bottoms so rocks sit planted in snow
    const yf = y < 0 ? y * 0.55 : y * 0.78;
    rPos.setXYZ(i, x * d, yf * d, z * d);
  }
  rockGeo.computeVertexNormals();
  rockGeo.setAttribute('uv2', rockGeo.attributes.uv);

  const rNorm = rockGeo.attributes.normal as THREE.BufferAttribute;
  const rCol = new Float32Array(rPos.count * 3);
  for (let i = 0; i < rPos.count; i++) {
    if (isSummer) {
      // Mossy sunlit warm granite boulders on summer stage (zero snow!)
      const moss = smoothstep(0.45, 0.82, rNorm.getY(i));
      rCol[i * 3] = THREE.MathUtils.lerp(0.58, 0.34, moss);
      rCol[i * 3 + 1] = THREE.MathUtils.lerp(0.57, 0.46, moss);
      rCol[i * 3 + 2] = THREE.MathUtils.lerp(0.54, 0.24, moss);
    } else {
      const snow = smoothstep(0.42, 0.76, rNorm.getY(i));
      rCol[i * 3] = THREE.MathUtils.lerp(0.62, 0.94, snow);
      rCol[i * 3 + 1] = THREE.MathUtils.lerp(0.65, 0.97, snow);
      rCol[i * 3 + 2] = THREE.MathUtils.lerp(0.70, 1.0, snow);
    }
  }
  rockGeo.setAttribute('color', new THREE.BufferAttribute(rCol, 3));

  const rockMat = new THREE.MeshStandardMaterial({
    map: rockTex.map,
    normalMap: rockTex.normalMap,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughnessMap: rockTex.roughnessMap,
    roughness: 0.88,
    metalness: 0.04,
    aoMap: rockTex.aoMap,
    aoMapIntensity: 0.9,
    vertexColors: true,
  });

  const rockCoords: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }> = [];
  attempts = 0;
  while (rockCoords.length < 56 && attempts < 1100) {
    attempts++;
    const x = (rand() - 0.5) * 440 + 42;
    const z = (rand() - 0.5) * 440;
    if (isNearCabin(x, z, 9.5)) continue;
    if (isNearStartOrCheckpoint(x, z, 13, 7)) continue;
    const lx = (x - lakeCenter.x) / lakeRadiusX;
    const lz = (z - lakeCenter.y) / lakeRadiusZ;
    if (lx * lx + lz * lz < 1.12) continue;

    const n = findNearestSample(x, z);
    if (n.dist < roadWidth * 0.78 + 3.4) continue;

    // Avoid overlapping trees or other boulders
    let overlap = false;
    for (let t = 0; t < treeCoords.length; t++) {
      const dx = x - treeCoords[t].x;
      const dz = z - treeCoords[t].z;
      if (dx * dx + dz * dz < 4.6 * 4.6) {
        overlap = true;
        break;
      }
    }
    if (!overlap) {
      for (let r = 0; r < rockCoords.length; r++) {
        const dx = x - rockCoords[r].x;
        const dz = z - rockCoords[r].z;
        if (dx * dx + dz * dz < 5.5 * 5.5) {
          overlap = true;
          break;
        }
      }
    }
    if (overlap) continue;

    const y = getTerrainHeight(x, z);
    if (y < lakeY + 0.3) continue;
    const base = 0.85 + rand() * 1.75;
    rockCoords.push({
      x, y, z,
      sx: base * (0.9 + rand() * 0.45),
      sy: base * (0.65 + rand() * 0.4),
      sz: base * (0.9 + rand() * 0.45),
      yaw: rand() * Math.PI * 2,
    });
    if (Math.hypot(x, z) < 220) {
      colliders.push({ x, z, radius: base * 1.1, kind: 'rock' });
    }
  }

  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockCoords.length);
  rockInst.castShadow = true;
  rockInst.receiveShadow = true;
  rockCoords.forEach((rc, idx) => {
    // Sink boulder bases firmly into snow so slopes never expose floating undersides
    _pos.set(rc.x, rc.y - rc.sy * 0.08, rc.z);
    _quat.setFromAxisAngle(up, rc.yaw);
    _scale.set(rc.sx, rc.sy, rc.sz);
    _mat.compose(_pos, _quat, _scale);
    rockInst.setMatrixAt(idx, _mat);
    const tone = 0.88 + (idx % 5) * 0.038;
    tintColor.setRGB(tone, tone, tone * 1.03);
    rockInst.setColorAt(idx, tintColor);
  });
  rockInst.instanceMatrix.needsUpdate = true;
  if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
  rockInst.computeBoundingSphere();
  group.add(rockInst);
  disposables.push(rockGeo, rockMat);

  // Minimap simplified coordinates
  const minimapPoints: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < sampleCount; i += 4) {
    minimapPoints.push({ x: samples[i].x, z: samples[i].z });
  }

  // Garage showcase spot overlooking the frozen lake
  const garageSample = samples[2];
  const garageSpot = {
    pos: new THREE.Vector3(garageSample.x, garageSample.y + 0.06, garageSample.z),
    heading: Math.atan2(garageSample.tx, garageSample.tz),
  };

  // Smoothly interpolate road elevation & hill slope between adjacent track samples (no 4m staircases!)
  const computeSmoothRoad = (x: number, z: number, bestIdx: number, signedOff: number, halfW: number) => {
    const s = samples[bestIdx];
    const along = (x - s.x) * s.tx + (z - s.z) * s.tz;
    const neighborIdx = along >= 0
      ? (bestIdx + 1) % sampleCount
      : (bestIdx - 1 + sampleCount) % sampleCount;
    const nb = samples[neighborIdx];
    const sx = nb.x - s.x;
    const sz = nb.z - s.z;
    const segLenSq = Math.max(0.001, sx * sx + sz * sz);
    const segLen = Math.sqrt(segLenSq);
    const proj = clamp(((x - s.x) * sx + (z - s.z) * sz) / segLenSq, 0, 1);
    const interpY = s.y + (nb.y - s.y) * proj;
    const crown = (1 - clamp(Math.abs(signedOff) / halfW, 0, 1)) * 0.08 + 0.06;
    const slopeAlongSeg = (nb.y - s.y) / segLen;
    const slopeX = slopeAlongSeg * (sx / segLen);
    const slopeZ = slopeAlongSeg * (sz / segLen);
    return { roadH: interpY + crown, slopeX, slopeZ };
  };

  // Query function for vehicle physics (O(1) cached local window lookup!)
  const query = (x: number, z: number): TrackQueryResult => {
    const n = findNearestSample(x, z, true);
    const halfW = n.sample.width * 0.5;
    const smoothRoad = computeSmoothRoad(x, z, n.index, n.signedOffset, halfW);
    const roadH = smoothRoad.roadH;
    const onRoad = n.dist <= halfW + 0.9;
    const terrainH = onRoad ? roadH : getTerrainHeightWithSample(x, z, n);
    const lx = (x - lakeCenter.x) / lakeRadiusX;
    const lz = (z - lakeCenter.y) / lakeRadiusZ;
    const onLake = !onRoad && lx * lx + lz * lz < 0.96 && terrainH <= lakeY + 0.12;
    const height = onRoad ? roadH : onLake ? lakeY + 0.03 : Math.max(terrainH, lakeY + 0.03);

    // Real terrain & road hill slope (so cars tilt and feel gravity on BOTH road hills and deep snow!)
    let slopeX = 0;
    let slopeZ = 0;
    let normalY = 1;
    if (onRoad) {
      slopeX = smoothRoad.slopeX;
      slopeZ = smoothRoad.slopeZ;
      normalY = 1 / Math.sqrt(1 + slopeX * slopeX + slopeZ * slopeZ);
    } else if (!onLake) {
      const eps = 0.8;
      const hx = getTerrainHeightWithSample(x + eps, z, n);
      const hxm = getTerrainHeightWithSample(x - eps, z, n);
      const hz = getTerrainHeightWithSample(x, z + eps, n);
      const hzm = getTerrainHeightWithSample(x, z - eps, n);
      slopeX = (hx - hxm) / (2 * eps);
      slopeZ = (hz - hzm) / (2 * eps);
      normalY = 1 / Math.sqrt(1 + slopeX * slopeX + slopeZ * slopeZ);
    }

    let surface: 'packed' | 'ice' | 'deep_snow' | 'water' = 'packed';
    if (onLake) {
      surface = isSummer ? 'water' : 'ice';
    } else if (!onRoad) {
      surface = 'deep_snow';
    } else if (!isSummer && n.sample.isIce) {
      surface = 'ice';
    }

    return {
      height,
      roadHeight: roadH,
      distFromCenter: n.dist,
      signedOffset: n.signedOffset,
      roadWidth: n.sample.width,
      sample: n.sample,
      sampleIndex: n.index,
      surface,
      offTrack: !onLake && n.dist > halfW + 1.4,
      normalY,
      slopeX,
      slopeZ,
    };
  };

  // Ultra-fast height + ice check for snow berm grid & 4-wheel suspension sampling (never mutates lastHintIdx)
  const queryHeightFast = (x: number, z: number): { height: number; isIce: boolean } => {
    let bestIdx = lastHintIdx;
    let bestDistSq = Infinity;
    const win = 14;
    for (let off = -win; off <= win; off++) {
      const i = (lastHintIdx + off + sampleCount) % sampleCount;
      const s = samples[i];
      const dx = x - s.x;
      const dz = z - s.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
    const s = samples[bestIdx];
    const dist = Math.sqrt(bestDistSq);
    const halfW = s.width * 0.5;
    if (dist <= halfW + 0.9) {
      const signedOff = (x - s.x) * s.rx + (z - s.z) * s.rz;
      const smoothRoad = computeSmoothRoad(x, z, bestIdx, signedOff, halfW);
      return { height: smoothRoad.roadH, isIce: !isSummer && !!s.isIce };
    }
    const lx = (x - lakeCenter.x) / lakeRadiusX;
    const lz = (z - lakeCenter.y) / lakeRadiusZ;
    const inLakeEllipse = lx * lx + lz * lz < 0.96;
    const tH = getTerrainHeightWithSample(x, z, { dist, sample: s });
    if (inLakeEllipse && tH <= lakeY + 0.12) {
      return { height: lakeY + 0.03, isIce: !isSummer };
    }
    return { height: Math.max(tH, lakeY + 0.03), isIce: false };
  };

  return {
    stageId,
    group,
    samples,
    roadWidth,
    totalLength,
    minimapPoints,
    checkpoints,
    colliders,
    isSummer,
    reflector,
    iceOverlay,
    waterMat,
    lakeY,
    lakeInfo: { x: lakeCenter.x, z: lakeCenter.y, rx: lakeRadiusX, rz: lakeRadiusZ },
    cabinPoints,
    worldRadius: 345,
    garageSpot,
    query,
    queryHeightFast,
    getTerrainHeight,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
      if (reflector) {
        reflector.dispose?.();
      }
    },
  };
}
