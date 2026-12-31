import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { buildRallyCar, type BuiltCar } from './carBuilder';
import { buildTrack, type BuiltTrack } from './track';
import { SnowDeformationField } from './snowDeformation';
import { WaterWakeField } from './waterWake';
import {
  createProceduralHdriTexture,
  createSnowParticleTexture,
  createTireTrackTextures,
  getSkyPreset,
} from './textures';
import { RallyAudio } from './audio';
import { clamp } from './noise';
import type {
  CameraMode,
  CarConfig,
  ControlSettings,
  GameMode,
  GraphicsSettings,
  InputState,
  RaceType,
  StageId,
  TelemetryData,
  TurnHint,
} from './types';

// Pre-allocated math helpers (zero GC inside animation loop)
const _v3a = new THREE.Vector3();
const _v3b = new THREE.Vector3();
const _sunProj = new THREE.Vector3();

/**
 * Continuous 4-wheel carved snow-rut ribbon using ring-buffered quad strips.
 * Renders depressed AO groove + raised sunlit snow berms via normal/roughness maps.
 */
class WheelRutRibbon {
  public readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly maxQuads: number;
  private readonly posArr: Float32Array;
  private readonly normArr: Float32Array;
  private readonly uvArr: Float32Array;
  private readonly colArr: Float32Array;
  private cursor = 0;
  private hasPrev = false;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private prevLeftX = 0;
  private prevLeftZ = 0;
  private prevRightX = 0;
  private prevRightZ = 0;
  private vAccum = 0;
  private dirty = false;

  constructor(maxQuads: number, mat: THREE.Material) {
    this.maxQuads = maxQuads;
    const vertCount = maxQuads * 6; // 2 triangles per quad
    this.posArr = new Float32Array(vertCount * 3);
    this.normArr = new Float32Array(vertCount * 3);
    this.uvArr = new Float32Array(vertCount * 2);
    this.colArr = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      this.posArr[i * 3 + 1] = -500;
      this.normArr[i * 3 + 1] = 1;
      this.colArr[i * 3] = 1;
      this.colArr[i * 3 + 1] = 1;
      this.colArr[i * 3 + 2] = 1;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.normArr, 3));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(this.uvArr, 2));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    // Standard render order (0) so fences, barriers, rocks, and wheels naturally occlude ruts
    this.mesh.renderOrder = 0;
  }

  public breakRibbon(): void {
    this.hasPrev = false;
  }

  public clear(): void {
    this.hasPrev = false;
    this.cursor = 0;
    this.vAccum = 0;
    for (let i = 0; i < this.maxQuads * 6; i++) {
      this.posArr[i * 3 + 1] = -500;
    }
    this.dirty = true;
    this.flush();
  }

  public addPoint(
    x: number,
    y: number,
    z: number,
    halfWidth: number,
    intensity: number,
    isIce: boolean,
    slopeX: number,
    slopeZ: number
  ): void {
    if (!this.hasPrev) {
      this.hasPrev = true;
      this.prevX = x;
      this.prevY = y;
      this.prevZ = z;
      // Equal sentinel values trigger perpendicular alignment on the first segment
      this.prevLeftX = x;
      this.prevLeftZ = z;
      this.prevRightX = x;
      this.prevRightZ = z;
      return;
    }

    const dx = x - this.prevX;
    const dz = z - this.prevZ;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.44) return;

    // Break ribbon on teleports/resets
    if (dist > 8.0) {
      this.hasPrev = false;
      return;
    }

    const inv = 1 / dist;
    const dirX = dx * inv;
    const dirZ = dz * inv;
    const rightX = -dirZ;
    const rightZ = dirX;

    const lx = x - rightX * halfWidth;
    const lz = z - rightZ * halfWidth;
    const rx = x + rightX * halfWidth;
    const rz = z + rightZ * halfWidth;

    const v0 = this.vAccum;
    const v1 = this.vAccum + dist * 0.65;
    this.vAccum = v1;

    // Surface normal approximation for realistic directional sun lighting on carved trench walls
    const nx = -slopeX;
    const nz = -slopeZ;
    const nLen = Math.hypot(nx, 1, nz);
    const nnx = nx / nLen;
    const nny = 1 / nLen;
    const nnz = nz / nLen;

    // Slightly fainter icy scratch on frozen lake/ice vs deep snow blue-tinted trench
    const shade = isIce ? 0.62 * intensity : intensity;
    const cr = isIce ? 0.85 * shade : 1.0 * shade;
    const cg = isIce ? 0.92 * shade : 1.0 * shade;
    const cb = 1.0 * shade;

    const baseV = this.cursor * 6;
    this.cursor = (this.cursor + 1) % this.maxQuads;

    // If first quad segment right after reset, align previous left/right perpendicular
    const alignFirst = this.prevLeftX === this.prevRightX && this.prevLeftZ === this.prevRightZ;
    const plx = alignFirst ? this.prevX - rightX * halfWidth : this.prevLeftX;
    const plz = alignFirst ? this.prevZ - rightZ * halfWidth : this.prevLeftZ;
    const prx = alignFirst ? this.prevX + rightX * halfWidth : this.prevRightX;
    const prz = alignFirst ? this.prevZ + rightZ * halfWidth : this.prevRightZ;

    // Triangle 1: (PL, PR, L)  Triangle 2: (PR, R, L) — direct typed-array writes (zero GC)
    const py = this.prevY;
    const p = this.posArr;
    const n = this.normArr;
    const u = this.uvArr;
    const c = this.colArr;

    let v3 = baseV * 3;
    let v2 = baseV * 2;
    // v0: PL
    p[v3] = plx; p[v3 + 1] = py; p[v3 + 2] = plz; u[v2] = 0; u[v2 + 1] = v0;
    // v1: PR
    v3 += 3; v2 += 2;
    p[v3] = prx; p[v3 + 1] = py; p[v3 + 2] = prz; u[v2] = 1; u[v2 + 1] = v0;
    // v2: L
    v3 += 3; v2 += 2;
    p[v3] = lx; p[v3 + 1] = y; p[v3 + 2] = lz; u[v2] = 0; u[v2 + 1] = v1;
    // v3: PR
    v3 += 3; v2 += 2;
    p[v3] = prx; p[v3 + 1] = py; p[v3 + 2] = prz; u[v2] = 1; u[v2 + 1] = v0;
    // v4: R
    v3 += 3; v2 += 2;
    p[v3] = rx; p[v3 + 1] = y; p[v3 + 2] = rz; u[v2] = 1; u[v2 + 1] = v1;
    // v5: L
    v3 += 3; v2 += 2;
    p[v3] = lx; p[v3 + 1] = y; p[v3 + 2] = lz; u[v2] = 0; u[v2 + 1] = v1;

    for (let k = 0; k < 6; k++) {
      const idx = (baseV + k) * 3;
      n[idx] = nnx;
      n[idx + 1] = nny;
      n[idx + 2] = nnz;
      c[idx] = cr;
      c[idx + 1] = cg;
      c[idx + 2] = cb;
    }

    this.prevX = x;
    this.prevY = y;
    this.prevZ = z;
    this.prevLeftX = lx;
    this.prevLeftZ = lz;
    this.prevRightX = rx;
    this.prevRightZ = rz;
    this.dirty = true;
  }

  public flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.normal as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.geo.dispose();
  }
}

// Combined Motion Blur + Solar Light Scattering + Color Grading ShaderPass (linear space, before OutputPass)
const RallyPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    uBlurStrength: { value: 0.0 },
    uScatterStrength: { value: 0.0 },
    uSunScreen: { value: new THREE.Vector2(0.5, 0.5) },
    uSunVisible: { value: 0.0 },
    uSunColor: { value: new THREE.Color('#ffdcb0') },
    uShadowTint: { value: new THREE.Color('#8fb0d8') },
    uHighlightTint: { value: new THREE.Color('#ffeed6') },
    uContrast: { value: 1.06 },
    uSaturation: { value: 1.08 },
    uVignette: { value: 0.28 },
    uChroma: { value: 0.0 },
    uImpactFlash: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uBlurStrength;
    uniform float uScatterStrength;
    uniform vec2 uSunScreen;
    uniform float uSunVisible;
    uniform vec3 uSunColor;
    uniform vec3 uShadowTint;
    uniform vec3 uHighlightTint;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uVignette;
    uniform float uChroma;
    uniform float uImpactFlash;
    varying vec2 vUv;

    void main() {
      vec2 center = vec2(0.5, 0.44);
      vec2 dir = vUv - center;
      float dist = length(dir);

      // 1. Speed-driven directional radial motion blur
      vec3 col = vec3(0.0);
      if (uBlurStrength > 0.001) {
        vec2 stepUv = dir * uBlurStrength * (0.012 + dist * 0.032);
        // Subtle chromatic edge dispersion at very high speeds
        float cOff = uChroma * dist;
        col.r += texture2D(tDiffuse, vUv - stepUv * 0.0 - dir * cOff).r * 0.30;
        col.g += texture2D(tDiffuse, vUv).g * 0.30;
        col.b += texture2D(tDiffuse, vUv + dir * cOff).b * 0.30;
        col += texture2D(tDiffuse, vUv - stepUv * 0.45).rgb * 0.24;
        col += texture2D(tDiffuse, vUv - stepUv * 0.90).rgb * 0.19;
        col += texture2D(tDiffuse, vUv - stepUv * 1.45).rgb * 0.15;
        col += texture2D(tDiffuse, vUv - stepUv * 2.05).rgb * 0.12;
      } else {
        col = texture2D(tDiffuse, vUv).rgb;
      }

      // 2. Screen-space solar light scattering + subtle anamorphic horizontal streak
      if (uScatterStrength > 0.001 && uSunVisible > 0.01) {
        vec2 toSun = vUv - uSunScreen;
        float sunDist = length(toSun);
        float halo = exp(-sunDist * 3.8) * 0.36 + exp(-sunDist * 14.0) * 0.62;
        float angle = atan(toSun.y, toSun.x);
        float rays = 0.74 + 0.26 * sin(angle * 12.0) * sin(angle * 7.0 + 1.2);
        // Subtle wide anamorphic flare across the horizon when facing the low arctic sun
        float streak = exp(-abs(toSun.y) * 42.0) * exp(-abs(toSun.x) * 3.2) * 0.22;
        col += uSunColor * (halo * rays * 0.58 + streak) * uScatterStrength * uSunVisible;
      }

      // 3. Filmic color grading (split toning + balanced contrast + saturation)
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowMask = 1.0 - smoothstep(0.0, 0.48, luma);
      float highMask = smoothstep(0.45, 1.2, luma);
      col *= mix(vec3(1.0), uShadowTint, shadowMask * 0.17);
      col *= mix(vec3(1.0), uHighlightTint, highMask * 0.13);

      // Gentle filmic power-curve contrast (preserves deep shadow detail & crisp bright snow highlights)
      col = max(col, vec3(0.0));
      col = pow(max(col, vec3(1e-4)), vec3(uContrast));

      // Saturation
      float gradedLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(gradedLuma), col, uSaturation);

      // Soft cinematic vignette
      float vig = smoothstep(0.98, 0.36, dist * 1.15);
      col *= mix(1.0 - uVignette, 1.0, vig);

      // Subtle warm crimson-amber edge pulse on heavy collisions (zero HUD clutter)
      if (uImpactFlash > 0.002) {
        float edge = smoothstep(0.28, 0.88, dist * 1.18);
        col = mix(col, col + vec3(0.55, 0.14, 0.06), edge * uImpactFlash * 0.65);
      }

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};

// Procedural Sky Dome with Rayleigh + Mie atmospheric scattering
function createSkyDomeShader(sunDir: THREE.Vector3, zenith: THREE.Color, horizon: THREE.Color, sunColor: THREE.Color) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDir.clone() },
      uZenith: { value: zenith.clone() },
      uHorizon: { value: horizon.clone() },
      uSunColor: { value: sunColor.clone() },
      uScatterBoost: { value: 1.0 },
      uTime: { value: 0.0 },
      uAurora: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunColor;
      uniform float uScatterBoost;
      uniform float uTime;
      uniform float uAurora;
      varying vec3 vWorldDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float elev = max(dir.y, -0.15);
        float t = pow(clamp(elev, 0.0, 1.0), 0.50);
        vec3 sky = mix(uHorizon, uZenith, t);

        // Soft horizon Rayleigh atmospheric mist band
        float hBand = exp(-abs(elev) * 9.0);
        sky = mix(sky, uHorizon * 1.14, hBand * 0.58);

        // Mie forward light scattering around the arctic sun
        float sunDot = max(0.0, dot(dir, normalize(uSunDir)));
        float mie = (pow(sunDot, 9.0) * 0.34 + pow(sunDot, 58.0) * 0.88) * uScatterBoost;
        float sunDisc = smoothstep(0.9980, 0.9994, sunDot) * 2.5;
        sky += uSunColor * (mie + sunDisc);

        // Multi-layered slowly drifting alpine cirrus clouds with sunlit silver lining
        if (elev > 0.025) {
          vec2 drift = vec2(uTime * 0.011, uTime * 0.004);
          vec2 cuv = dir.xz / (elev + 0.17) * 1.38 + drift;
          float c1 = vnoise(cuv * 1.15 + vec2(2.1, -1.3));
          float c2 = vnoise(cuv * 2.55 - vec2(0.7, 3.4) + drift * 0.6);
          float c3 = vnoise(cuv * 5.2 + vec2(4.1, 1.2));
          float cloudShape = c1 * 0.58 + c2 * 0.28 + c3 * 0.14;
          float cloud = smoothstep(0.54, 0.85, cloudShape) * smoothstep(0.025, 0.22, elev);
          vec3 cloudShadow = mix(uHorizon * 0.82, vec3(0.76, 0.84, 0.94), 0.45);
          vec3 cloudLit = mix(vec3(0.96, 0.98, 1.0), uSunColor * 1.24, pow(sunDot, 2.8) * 0.75);
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.45, 0.82, c1 + pow(sunDot, 4.0) * 0.4));
          sky = mix(sky, cloudCol, cloud * 0.48);

          // Subtle arctic aurora ribbon during polar dawn
          if (uAurora > 0.01) {
            vec2 aUv = dir.xz / (elev + 0.25);
            float wave = sin(aUv.x * 2.2 + uTime * 0.14) * 0.45 + cos(aUv.y * 1.7 - uTime * 0.09) * 0.3;
            float ribbon = exp(-pow((aUv.y - 0.65 - wave) * 2.8, 2.0));
            float shimmer = 0.55 + 0.45 * vnoise(vec2(aUv.x * 4.5 + uTime * 0.06, uTime * 0.08));
            float aMask = ribbon * shimmer * smoothstep(0.06, 0.32, elev) * smoothstep(0.85, 0.38, elev) * uAurora;
            vec3 aCol = mix(vec3(0.14, 0.92, 0.68), vec3(0.32, 0.52, 0.96), clamp(elev * 1.6 - 0.15, 0.0, 1.0));
            sky += aCol * aMask * 0.34;
          }
        }

        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
}

interface EngineCallbacks {
  onTelemetry: (data: TelemetryData) => void;
  onModeChange: (mode: GameMode) => void;
  onWebglError?: (message: string) => void;
}

export class RallyEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private isSoftwareGl: boolean;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private postPass: ShaderPass | null = null;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private skyMesh: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private sunDir = new THREE.Vector3(0.58, 0.24, -0.78).normalize();
  private sunColor = new THREE.Color('#ffdcb0');

  private track: BuiltTrack;
  private car: BuiltCar;
  private audio = new RallyAudio();

  private carConfig: CarConfig;
  private graphics: GraphicsSettings;
  private controls: ControlSettings;
  private stageId: StageId;
  private raceType: RaceType = 'rally';
  private mode: GameMode = 'garage';
  private cameraMode: CameraMode = 'chase';

  // Particle systems (GPU-wrapped falling snow + pooled tire spray)
  private snowFallPoints: THREE.Points;
  private snowFallGeo: THREE.BufferGeometry;
  private snowFallMat: THREE.ShaderMaterial;
  private snowFallCount = 720;
  private snowTime = 0;
  private sprayPoints: THREE.Points;
  private sprayGeo: THREE.BufferGeometry;
  private sprayMat: THREE.PointsMaterial;
  private lastSprayKind: 'snow' | 'dust' | 'water' = 'snow';
  private sprayCount = 340;
  private sprayPos: Float32Array;
  private sprayVel: Float32Array;
  private sprayLife: Float32Array;
  private sprayCursor = 0;
  private sprayDirty = false;
  // Spatial nearby-collider cache (refreshed only when car moves > 12m, cutting collider checks by ~95%)
  private nearbyColliders: BuiltTrack['colliders'] = [];
  private lastColCacheX = 999999;
  private lastColCacheZ = 999999;

  // Real-time GPU Snow Deformation Heightmap + 3D Displaced Berm Patch + Distant Ground-Hugging Ribbons
  private snowField: SnowDeformationField;
  private wakeField: WaterWakeField;
  private wasInWater = false;
  private splashRingAccum = 0;
  private splashRingGeo: THREE.RingGeometry;
  private splashRings: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; life: number; maxLife: number }> = [];
  private splashRingCursor = 0;

  // Dedicated flying crash debris & metallic spark burst pool
  private debrisPoints: THREE.Points;
  private debrisGeo: THREE.BufferGeometry;
  private debrisMat: THREE.PointsMaterial;
  private debrisCount = 120;
  private debrisPos: Float32Array;
  private debrisCol: Float32Array;
  private debrisVel: Float32Array;
  private debrisLife: Float32Array;
  private debrisCursor = 0;
  private debrisDirty = false;
  private crashPitch = 0;
  private crashRoll = 0;
  private impactFlash = 0;
  private impactSfxCooldown = 0;

  private bermGeo: THREE.PlaneGeometry;
  private bermMat: THREE.ShaderMaterial;
  private bermMesh: THREE.Mesh;
  private bermSpan: number;
  private bermSegs: number;
  private bermStep: number;
  private bermValidAttr: THREE.BufferAttribute;
  private bermCellX = 999999;
  private bermCellZ = 999999;
  private wheelPrevX = [0, 0, 0, 0];
  private wheelPrevZ = [0, 0, 0, 0];
  private wheelPrevValid = [false, false, false, false];
  private wheelPhase = [0, 0, 0, 0];

  private rutRibbons: WheelRutRibbon[] = [];
  private rutMat: THREE.MeshStandardMaterial;
  private rutTextures: { map: THREE.DataTexture; normalMap: THREE.DataTexture; roughnessMap: THREE.DataTexture };
  private isMobileGpu: boolean;
  private sinkDepth = 0;

  // Input state
  private input: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, boost: false };
  private keys = new Set<string>();
  private touchSteer = 0;
  private touchThrottle = 0;
  private touchBrake = 0;
  private touchHandbrake = false;
  private touchBoost = false;
  private tiltSteer = 0;

  // Physics state
  private carPos = new THREE.Vector3();
  private carVel = new THREE.Vector3();
  private heading = 0; // radians around Y (0 = +Z)
  private yawRate = 0;
  private steerVisual = 0;
  private wheelSpin = 0;
  private pitchBody = 0;
  private rollBody = 0;
  private groundY = 0;
  private carVelY = 0;
  private airborne = false;
  private airTime = 0;
  private suspensionDip = 0;
  private airPitch = 0;
  private prevGroundTarget = 0;
  private lastSlopeX = 0;
  private lastSlopeZ = 0;
  private tiltQuat = new THREE.Quaternion();
  private targetTiltQuat = new THREE.Quaternion();
  private identityQuat = new THREE.Quaternion();
  private tiltMatrix = new THREE.Matrix4();
  private tiltXAxis = new THREE.Vector3(1, 0, 0);
  private tiltYAxis = new THREE.Vector3(0, 1, 0);
  private tiltZAxis = new THREE.Vector3(0, 0, 1);
  private wheelHeights = [0, 0, 0, 0];
  private wheelOffsetsY = [0, 0, 0, 0];
  private wheelFwdSlope = 0;
  private wheelXSlope = 0;
  private prevSpeed = 0;
  private screenShake = 0;
  private exhaustPop = 0;
  private boostCharge = 0.65;
  private boosting = false;
  private currentSurface: 'packed' | 'ice' | 'deep_snow' | 'water' = 'packed';
  private offTrack = false;
  private wrongWay = false;

  // Race timing state
  private lap = 1;
  private totalLaps = 3;
  private raceTimeMs = 0;
  private lapStartMs = 0;
  private bestLapMs: number | null = null;
  private lastLapMs: number | null = null;
  private nextCheckpoint = 0;
  private driftScore = 0;
  private activeDrift = 0;
  private driftAngleDeg = 0;
  private driftState = 0;
  private driftCombo = 1;
  private driftGraceTimer = 0;
  private driftChainTime = 0;
  private lastComboTier = 1;
  private countdownTimer = 0;
  private lastCountdownInt = 4;
  private lastSampleProgress = 0;
  private newRecord = false;
  private storedBestLap: number | null = null;
  private goFlashTimer = 0;
  private checkpointFlashTimer = 0;
  private lapFlashTimer = 0;
  private turnHint: TurnHint = 'none';
  private turnDistanceM = 0;
  private distanceM = 0;
  private maxSpeedKmh = 0;

  // Camera state
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camLean = 0;
  private idleTimer = 0;
  private idleCinemaActive = false;
  private idleCinemaTime = 0;
  private garageOrbitAngle = 0.65;
  private garageOrbitPitch = 0.24;
  private garageOrbitDist = 7.4;
  private garageDragging = false;
  private garageLastX = 0;
  private garageLastY = 0;

  // Loop management
  private frameId = 0;
  private lastTime = 0;
  private hudEmitAccum = 0;
  private disposed = false;

  constructor(
    container: HTMLElement,
    initialCar: CarConfig,
    initialGraphics: GraphicsSettings,
    initialControls: ControlSettings,
    initialStage: StageId,
    callbacks: EngineCallbacks
  ) {
    this.container = container;
    this.carConfig = { ...initialCar };
    this.graphics = { ...initialGraphics };
    this.controls = { ...initialControls };
    this.stageId = initialStage;
    this.callbacks = callbacks;

    // Software WebGL detection (per Three.js skill §2.1)
    this.isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    this.isMobileGpu =
      window.matchMedia('(pointer: coarse)').matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl && !this.isMobileGpu,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.graphics.exposure;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, this.isMobileGpu ? 1.75 : 2.0)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.graphics.softShadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);

    const canvas = this.renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      56,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.2,
      1200
    );

    // PMREM for procedural HDRI sky environment
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmrem.compileEquirectangularShader();

    // Lighting rig (3-point warm/cool alpine contrast, <= 1 shadow caster)
    this.hemiLight = new THREE.HemisphereLight(0xa6c5eb, 0x5c738c, 1.05);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffdcb0, 2.75);
    this.sunLight.castShadow = !this.isSoftwareGl && this.graphics.softShadows;
    const shadowSize = this.isMobileGpu ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    const sd = 34;
    this.sunLight.shadow.camera.left = -sd;
    this.sunLight.shadow.camera.right = sd;
    this.sunLight.shadow.camera.top = sd;
    this.sunLight.shadow.camera.bottom = -sd;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 160;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.sunLight.shadow.radius = 3.2;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x88b4e8, 0.75);
    this.rimLight.position.set(-40, 28, 35);
    this.scene.add(this.rimLight);

    // Procedural atmospheric Sky Dome with Rayleigh/Mie scattering
    const skyPreset = getSkyPreset(this.graphics.timeOfDay);
    this.skyMat = createSkyDomeShader(skyPreset.sunDir, skyPreset.zenithColor, skyPreset.horizonColor, skyPreset.sunColor);
    const skyGeo = new THREE.SphereGeometry(620, 32, 20);
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.scene.add(this.skyMesh);

    // Real-time world-snapped GPU snow deformation heightmap (shared by terrain, road, ice & 3D berms)
    this.snowField = new SnowDeformationField(this.isMobileGpu);
    // Real-time river wake, expanding V-waves & foam field (sleeps on land for zero cost!)
    this.wakeField = new WaterWakeField(56, -12, 74, 92);

    // Build Track & Rally Car
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.track = buildTrack(
      this.stageId,
      maxAniso,
      this.isSoftwareGl,
      this.graphics.planarReflections,
      this.snowField.uniforms,
      this.wakeField.uniforms
    );
    this.scene.add(this.track.group);
    if (this.track.isSummer) {
      this.wakeField.reconfigure(
        this.track.lakeInfo.x,
        this.track.lakeInfo.z,
        this.track.lakeInfo.rx,
        this.track.lakeInfo.rz
      );
    }

    this.car = buildRallyCar(this.carConfig, this.isSoftwareGl);
    this.scene.add(this.car.root);

    // Apply HDRI sky, lighting & fog
    this.applySkyAndLighting();

    // GPU-driven Snowfall Volume (zero CPU loop, zero buffer upload per frame!)
    const snowSprite = createSnowParticleTexture();
    const fallPos = new Float32Array(this.snowFallCount * 3);
    const fallSeed = new Float32Array(this.snowFallCount);
    for (let i = 0; i < this.snowFallCount; i++) {
      fallPos[i * 3] = Math.random() * 88;
      fallPos[i * 3 + 1] = Math.random() * 34;
      fallPos[i * 3 + 2] = Math.random() * 88;
      fallSeed[i] = Math.random() * 100;
    }
    this.snowFallGeo = new THREE.BufferGeometry();
    this.snowFallGeo.setAttribute('position', new THREE.BufferAttribute(fallPos, 3));
    this.snowFallGeo.setAttribute('aSeed', new THREE.BufferAttribute(fallSeed, 1));
    this.snowFallMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uMap: { value: snowSprite },
        uTime: { value: 0 },
        uCamPos: { value: new THREE.Vector3() },
        uIntensity: { value: this.graphics.snowfallIntensity },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        uniform vec3 uCamPos;
        uniform float uIntensity;
        varying float vAlpha;
        void main() {
          vec3 boxSize = vec3(88.0, 34.0, 88.0);
          vec3 p = position;
          float speed = 3.6 + uIntensity * 4.2;
          p.x += uTime * (2.6 + uIntensity * 2.5) + sin(uTime * 0.9 + aSeed) * 1.4;
          p.y -= uTime * speed * (0.75 + fract(aSeed) * 0.5);
          p.z += uTime * 1.1 + cos(uTime * 0.7 + aSeed * 1.3) * 1.1;
          vec3 wrapped = mod(p - uCamPos + boxSize * 0.5, boxSize) - boxSize * 0.5 + uCamPos;
          wrapped.y = mod(p.y - (uCamPos.y - 8.0), boxSize.y) + (uCamPos.y - 8.0);
          vec4 mv = modelViewMatrix * vec4(wrapped, 1.0);
          float dist = length(mv.xyz);
          gl_PointSize = clamp((135.0 / max(dist, 2.0)) * (0.7 + fract(aSeed * 3.1) * 0.55), 1.5, 9.0);
          vAlpha = smoothstep(46.0, 12.0, dist) * (0.45 + uIntensity * 0.4);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          if (tex.a < 0.05) discard;
          gl_FragColor = vec4(1.0, 1.0, 1.0, tex.a * vAlpha);
        }
      `,
    });
    this.snowFallPoints = new THREE.Points(this.snowFallGeo, this.snowFallMat);
    this.snowFallPoints.frustumCulled = false;
    this.scene.add(this.snowFallPoints);

    // Tire Snow Spray Rooster-Tail Particle Pool
    this.sprayPos = new Float32Array(this.sprayCount * 3);
    this.sprayVel = new Float32Array(this.sprayCount * 3);
    this.sprayLife = new Float32Array(this.sprayCount);
    for (let i = 0; i < this.sprayCount; i++) {
      this.sprayPos[i * 3 + 1] = -999;
      this.sprayLife[i] = 0;
    }
    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3));
    this.sprayMat = new THREE.PointsMaterial({
      map: snowSprite,
      color: 0xeaf4ff,
      size: 1.45,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.sprayPoints = new THREE.Points(this.sprayGeo, this.sprayMat);
    this.sprayPoints.frustumCulled = false;
    this.scene.add(this.sprayPoints);

    // Crash Debris & Metallic Spark Particle Pool (vertex-colored per impact material)
    this.debrisPos = new Float32Array(this.debrisCount * 3);
    this.debrisCol = new Float32Array(this.debrisCount * 3);
    this.debrisVel = new Float32Array(this.debrisCount * 3);
    this.debrisLife = new Float32Array(this.debrisCount);
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisPos[i * 3 + 1] = -999;
      this.debrisLife[i] = 0;
    }
    this.debrisGeo = new THREE.BufferGeometry();
    this.debrisGeo.setAttribute('position', new THREE.BufferAttribute(this.debrisPos, 3));
    this.debrisGeo.setAttribute('color', new THREE.BufferAttribute(this.debrisCol, 3));
    this.debrisMat = new THREE.PointsMaterial({
      size: 0.34,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.debrisPoints = new THREE.Points(this.debrisGeo, this.debrisMat);
    this.debrisPoints.frustumCulled = false;
    this.scene.add(this.debrisPoints);

    // Expanding 3D Water Ripple Ring Pool (hugs river surface when car enters/drives through water)
    this.splashRingGeo = new THREE.RingGeometry(0.72, 1.0, 28);
    this.splashRingGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xe6fbff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.splashRingGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      this.splashRings.push({ mesh, mat, life: 0, maxLife: 1.0 });
    }

    // Real 3D Vertex-Displaced Raised Snow Berm Patch around the car (strict depth test, discards untouched snow)
    this.bermSpan = 22;
    this.bermSegs = this.isMobileGpu ? 36 : 52;
    this.bermStep = this.bermSpan / this.bermSegs;
    this.bermGeo = new THREE.PlaneGeometry(this.bermSpan, this.bermSpan, this.bermSegs, this.bermSegs);
    this.bermGeo.rotateX(-Math.PI / 2);
    const bCount = this.bermGeo.attributes.position.count;
    const validArr = new Float32Array(bCount);
    this.bermValidAttr = new THREE.BufferAttribute(validArr, 1);
    this.bermGeo.setAttribute('aValid', this.bermValidAttr);

    this.bermMat = new THREE.ShaderMaterial({
      uniforms: {
        uSnowDeformMap: this.snowField.uniforms.uSnowDeformMap,
        uSnowDeformOrigin: this.snowField.uniforms.uSnowDeformOrigin,
        uSnowDeformSize: this.snowField.uniforms.uSnowDeformSize,
        uSnowTexelWorld: this.snowField.uniforms.uSnowTexelWorld,
        uSunDir: { value: skyPreset.sunDir.clone().normalize() },
        uSunColor: { value: new THREE.Color(skyPreset.sunColor) },
        uSkyColor: { value: new THREE.Color(skyPreset.horizonColor).lerp(new THREE.Color('#8cb2df'), 0.5) },
      },
      vertexShader: /* glsl */ `
        attribute float aValid;
        uniform sampler2D uSnowDeformMap;
        uniform vec2 uSnowDeformOrigin;
        uniform float uSnowDeformSize;
        varying vec2 vDefUv;
        varying float vBerm;
        varying float vValid;
        void main() {
          vec3 pos = position;
          vec2 uvDef = (pos.xz - uSnowDeformOrigin) / uSnowDeformSize;
          float edge = min(min(uvDef.x, 1.0 - uvDef.x), min(uvDef.y, 1.0 - uvDef.y));
          float edgeMask = smoothstep(0.0, 0.08, edge);
          float berm = texture2D(uSnowDeformMap, uvDef).g * edgeMask;
          // Push displaced snow physically UP out of the ground plane along tire edges
          pos.y += berm * 0.092 - 0.008;
          vDefUv = uvDef;
          vBerm = berm;
          vValid = aValid;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSnowDeformMap;
        uniform float uSnowDeformSize;
        uniform float uSnowTexelWorld;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        varying vec2 vDefUv;
        varying float vBerm;
        varying float vValid;
        void main() {
          if (vValid < 0.5 || vBerm < 0.075) discard;
          float stepUv = uSnowTexelWorld / uSnowDeformSize;
          float hL = texture2D(uSnowDeformMap, vDefUv - vec2(stepUv, 0.0)).g;
          float hR = texture2D(uSnowDeformMap, vDefUv + vec2(stepUv, 0.0)).g;
          float hD = texture2D(uSnowDeformMap, vDefUv - vec2(0.0, stepUv)).g;
          float hU = texture2D(uSnowDeformMap, vDefUv + vec2(0.0, stepUv)).g;
          vec3 n = normalize(vec3((hL - hR) * 5.2, 1.0, (hD - hU) * 5.2));
          float ndl = max(0.0, dot(n, normalize(uSunDir)));
          vec3 snowAlbedo = mix(vec3(0.76, 0.84, 0.94), vec3(0.97, 0.98, 1.0), smoothstep(0.08, 0.45, vBerm));
          vec3 col = snowAlbedo * (uSkyColor * 0.62 + uSunColor * ndl * 0.82);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      depthTest: true,
      depthWrite: true,
    });
    this.bermMesh = new THREE.Mesh(this.bermGeo, this.bermMat);
    this.bermMesh.frustumCulled = false;
    this.scene.add(this.bermMesh);

    // Distant residual 4-wheel ribbons (strictly grounded per wheel, minimal polygonOffset, zero barrier bleed!)
    this.rutTextures = createTireTrackTextures(maxAniso, 128);
    this.rutMat = new THREE.MeshStandardMaterial({
      map: this.rutTextures.map,
      normalMap: this.rutTextures.normalMap,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: this.rutTextures.roughnessMap,
      roughness: 0.95,
      metalness: 0.03,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      depthTest: true,
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -0.5,
      polygonOffsetUnits: -0.5,
      side: THREE.DoubleSide,
    });
    for (let w = 0; w < 4; w++) {
      const ribbon = new WheelRutRibbon(this.isMobileGpu ? 95 : 145, this.rutMat);
      this.rutRibbons.push(ribbon);
      this.scene.add(ribbon.mesh);
    }

    // Setup Post-Processing Composer (Half-res Bloom for 4x faster mobile fillrate + Motion Blur + Scattering + Color Grading)
    if (!this.isSoftwareGl) {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));

      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
        0.21,
        0.42,
        0.92
      );
      this.composer.addPass(this.bloomPass);

      this.postPass = new ShaderPass(RallyPostShader);
      this.composer.addPass(this.postPass);

      this.composer.addPass(new OutputPass());
      this.applyColorGradingPreset();
    }

    // Place car on garage/start spot
    this.placeCarAtStart();
    this.snapCameraImmediate();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Bind events
    this.bindEvents();
    this.audio.setMuted(this.controls.muted);

    // Start loop
    this.lastTime = performance.now();
    this.loop();
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    dom.addEventListener('webglcontextlost', this.handleContextLost);
    dom.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private unbindEvents(): void {
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    dom.removeEventListener('webglcontextlost', this.handleContextLost);
    dom.removeEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.composer) {
      this.composer.setSize(w, h);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    this.keys.add(e.code);
    this.audio.unlock();
    this.wakeIdleCinema();
    if (e.code === 'KeyC' && this.mode === 'racing') {
      this.cycleCamera();
    } else if (e.code === 'KeyR' && this.mode === 'racing') {
      this.resetCarToTrack();
    } else if (e.code === 'Escape' && (this.mode === 'racing' || this.mode === 'paused')) {
      this.togglePause();
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.audio.unlock();
    this.wakeIdleCinema();
    if (this.mode === 'garage') {
      this.garageDragging = true;
      this.garageLastX = e.clientX;
      this.garageLastY = e.clientY;
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.garageDragging || this.mode !== 'garage') return;
    const dx = e.clientX - this.garageLastX;
    const dy = e.clientY - this.garageLastY;
    this.garageLastX = e.clientX;
    this.garageLastY = e.clientY;
    this.garageOrbitAngle -= dx * 0.0065;
    this.garageOrbitPitch = clamp(this.garageOrbitPitch + dy * 0.004, 0.08, 0.62);
  };

  private handlePointerUp = (): void => {
    this.garageDragging = false;
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    this.callbacks.onWebglError?.('Contexto WebGL perdido. Recarregue para continuar.');
  };

  private handleContextRestored = (): void => {
    this.lastTime = performance.now();
    this.loop();
  };

  private applySkyAndLighting(): void {
    const preset = getSkyPreset(this.graphics.timeOfDay);
    const isSummer = this.track?.isSummer ?? false;
    this.sunDir.copy(preset.sunDir);
    this.sunColor.copy(preset.sunColor);

    const zenithCol = preset.zenithColor.clone();
    const horizonCol = preset.horizonColor.clone();
    const fogCol = preset.fogColor.clone();
    const ambSky = preset.ambientSky.clone();
    const ambGround = preset.ambientGround.clone();
    let hemiIntensity = preset.hemiIntensity;
    let keyIntensity = preset.keyIntensity;
    let fogDensity = this.graphics.timeOfDay === 'dawn' ? 0.0029 : 0.0025;

    if (isSummer) {
      // Crisp sunlit summer valley atmosphere (blue zenith, warm meadow bounce, zero snow fog/aurora)
      if (this.graphics.timeOfDay === 'dawn') {
        zenithCol.set('#2c6bb8');
        horizonCol.set('#cfe6f5');
        fogCol.set('#cfe2eb');
        this.sunColor.set('#ffe4bd');
        fogDensity = 0.0019;
      } else if (this.graphics.timeOfDay === 'sunset') {
        zenithCol.set('#284b7a');
        horizonCol.set('#f5b47c');
        fogCol.set('#e8be98');
        this.sunColor.set('#ffbe78');
        fogDensity = 0.0021;
      } else {
        zenithCol.set('#1f6fd1');
        horizonCol.set('#b8dcf5');
        fogCol.set('#c4e0f0');
        this.sunColor.set('#fff3dc');
        fogDensity = 0.0016;
      }
      ambSky.set('#9ecbf2');
      ambGround.set('#46633c');
      hemiIntensity = preset.hemiIntensity * 1.05;
      keyIntensity = preset.keyIntensity * 1.08;
    }

    this.scene.fog = new THREE.FogExp2(fogCol.getHex(), fogDensity);
    this.hemiLight.color.copy(ambSky);
    this.hemiLight.groundColor.copy(ambGround);
    this.hemiLight.intensity = hemiIntensity;
    this.sunLight.color.copy(this.sunColor);
    this.sunLight.intensity = keyIntensity;
    this.sunLight.castShadow = !this.isSoftwareGl && this.graphics.softShadows;

    this.skyMat.uniforms.uSunDir.value.copy(preset.sunDir);
    this.skyMat.uniforms.uZenith.value.copy(zenithCol);
    this.skyMat.uniforms.uHorizon.value.copy(horizonCol);
    this.skyMat.uniforms.uSunColor.value.copy(this.sunColor);
    this.skyMat.uniforms.uScatterBoost.value = this.graphics.lightScattering ? 1.18 : 0.15;
    this.skyMat.uniforms.uAurora.value = !isSummer && this.graphics.timeOfDay === 'dawn' ? 1.0 : 0.0;

    if (this.snowFallPoints) {
      this.snowFallPoints.visible = !isSummer && this.graphics.particles && this.graphics.snowfallIntensity > 0.02;
    }
    if (this.bermMesh) {
      this.bermMesh.visible = !isSummer;
    }
    if (this.bermMat) {
      this.bermMat.uniforms.uSunDir.value.copy(preset.sunDir).normalize();
      this.bermMat.uniforms.uSunColor.value.copy(this.sunColor);
      this.bermMat.uniforms.uSkyColor.value.copy(horizonCol).lerp(new THREE.Color('#8cb2df'), 0.5);
    }
    if (this.track?.waterMat) {
      this.track.waterMat.uniforms.uSunDir.value.copy(preset.sunDir).normalize();
      this.track.waterMat.uniforms.uSunColor.value.copy(this.sunColor);
      this.track.waterMat.uniforms.uSkyColor.value.copy(zenithCol).lerp(horizonCol, 0.55);
    }

    // Generate procedural equirectangular HDRI sky map -> PMREM environment reflections
    const hdriTex = createProceduralHdriTexture(this.graphics.timeOfDay);
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromEquirectangular(hdriTex);
    this.scene.environment = this.envRT.texture;
    hdriTex.dispose();

    this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.graphics.softShadows;
    this.renderer.toneMappingExposure = this.graphics.exposure;

    if (this.postPass) {
      this.postPass.uniforms.uSunColor.value.copy(this.sunColor);
    }
    this.applyColorGradingPreset();
  }

  private applyColorGradingPreset(): void {
    if (!this.postPass) return;
    const u = this.postPass.uniforms;
    if (this.graphics.colorGrading === 'arctic_cold') {
      u.uShadowTint.value.set('#6da0e8');
      u.uHighlightTint.value.set('#e2f2ff');
      u.uContrast.value = 1.08;
      u.uSaturation.value = 0.99;
      u.uVignette.value = 0.27;
    } else if (this.graphics.colorGrading === 'nordic_gold') {
      u.uShadowTint.value.set('#7a8eb5');
      u.uHighlightTint.value.set('#ffe2b0');
      u.uContrast.value = 1.07;
      u.uSaturation.value = 1.15;
      u.uVignette.value = 0.28;
    } else {
      // cinematic balanced crisp winter rally look
      u.uShadowTint.value.set('#86a9d6');
      u.uHighlightTint.value.set('#fff3e0');
      u.uContrast.value = 1.05;
      u.uSaturation.value = 1.09;
      u.uVignette.value = 0.22;
    }
  }

  // Public API for React UI
  public updateCarConfig(cfg: CarConfig): void {
    this.carConfig = { ...cfg };
    this.car.updateConfig(this.carConfig);
    this.sampleFourWheelTerrain(true, 0.016);
    this.syncCarTransform();
  }

  public updateGraphics(next: GraphicsSettings): void {
    const skyChanged = next.timeOfDay !== this.graphics.timeOfDay;
    const reflChanged = next.planarReflections !== this.graphics.planarReflections;
    this.graphics = { ...next };

    this.renderer.toneMappingExposure = this.graphics.exposure;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.graphics.softShadows;
    this.sunLight.castShadow = !this.isSoftwareGl && this.graphics.softShadows;
    this.skyMat.uniforms.uScatterBoost.value = this.graphics.lightScattering ? 1.15 : 0.15;
    this.snowFallPoints.visible = !this.track.isSummer && this.graphics.particles && this.graphics.snowfallIntensity > 0.02;
    this.sprayPoints.visible = this.graphics.particles;

    if (skyChanged) {
      this.applySkyAndLighting();
    } else {
      this.applyColorGradingPreset();
    }

    if (reflChanged) {
      this.rebuildTrack(this.stageId);
    }
  }

  public updateControls(next: ControlSettings): void {
    this.controls = { ...next };
    this.audio.setMuted(this.controls.muted);
  }

  public setTouchInput(input: { steer?: number; throttle?: number; brake?: number; handbrake?: boolean; boost?: boolean }): void {
    this.audio.unlock();
    if (input.steer !== undefined) this.touchSteer = clamp(input.steer, -1, 1);
    if (input.throttle !== undefined) this.touchThrottle = clamp(input.throttle, 0, 1);
    if (input.brake !== undefined) this.touchBrake = clamp(input.brake, 0, 1);
    if (input.handbrake !== undefined) this.touchHandbrake = input.handbrake;
    if (input.boost !== undefined) this.touchBoost = input.boost;
    if (
      Math.abs(this.touchSteer) > 0.05 ||
      this.touchThrottle > 0.05 ||
      this.touchBrake > 0.05 ||
      this.touchHandbrake ||
      this.touchBoost
    ) {
      this.wakeIdleCinema();
    }
  }

  public setTiltSteer(value: number): void {
    this.tiltSteer = clamp(value, -1, 1);
  }

  public rebuildTrack(stageId: StageId): void {
    this.stageId = stageId;
    this.scene.remove(this.track.group);
    this.track.dispose();
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.track = buildTrack(
      stageId,
      maxAniso,
      this.isSoftwareGl,
      this.graphics.planarReflections,
      this.snowField.uniforms,
      this.wakeField.uniforms
    );
    this.scene.add(this.track.group);
    if (this.track.isSummer) {
      this.wakeField.reconfigure(
        this.track.lakeInfo.x,
        this.track.lakeInfo.z,
        this.track.lakeInfo.rx,
        this.track.lakeInfo.rz
      );
    } else {
      this.wakeField.clear();
    }
    this.wasInWater = false;
    for (let i = 0; i < this.splashRings.length; i++) {
      this.splashRings[i].life = 0;
      this.splashRings[i].mesh.visible = false;
    }
    this.bermCellX = 999999;
    this.bermCellZ = 999999;
    this.lastColCacheX = 999999;
    this.lastColCacheZ = 999999;
    this.lastSprayKind = this.track.isSummer ? 'dust' : 'snow';
    this.sprayMat.color.setHex(this.track.isSummer ? 0xc8ab7e : 0xeaf4ff);
    this.applySkyAndLighting();
    this.clearSkidMarks();
    this.placeCarAtStart();
    this.snapCameraImmediate();
    this.emitTelemetry();
  }

  public startRace(type: RaceType, storedBestLap: number | null): void {
    this.audio.unlock();
    this.raceType = type;
    const isFreeRoam = type === 'free_roam';
    this.totalLaps = isFreeRoam ? 0 : type === 'time_trial' ? 1 : 3;
    this.storedBestLap = storedBestLap;
    this.newRecord = false;
    this.lap = 1;
    this.raceTimeMs = 0;
    this.lapStartMs = 0;
    this.bestLapMs = null;
    this.lastLapMs = null;
    this.nextCheckpoint = 0;
    this.driftScore = 0;
    this.activeDrift = 0;
    this.distanceM = 0;
    this.maxSpeedKmh = 0;
    this.boostCharge = isFreeRoam ? 1.0 : 0.65;
    this.countdownTimer = isFreeRoam ? 0 : 3.2;
    this.lastCountdownInt = isFreeRoam ? 0 : 4;
    this.lastSampleProgress = 0;
    this.goFlashTimer = 0;
    this.checkpointFlashTimer = 0;
    this.lapFlashTimer = 0;
    this.turnHint = 'none';
    this.turnDistanceM = 0;
    this.driftState = 0;
    this.driftCombo = 1;
    this.driftGraceTimer = 0;
    this.driftChainTime = 0;
    this.lastComboTier = 1;
    this.idleTimer = 0;
    this.idleCinemaActive = false;
    this.idleCinemaTime = 0;
    this.clearSkidMarks();
    this.placeCarAtStart();
    this.setMode(isFreeRoam ? 'racing' : 'countdown');
    this.cameraMode = 'chase';
  }

  private wakeIdleCinema(): void {
    this.idleTimer = 0;
    if (this.idleCinemaActive) {
      this.idleCinemaActive = false;
      this.emitTelemetry();
    }
  }

  public returnToGarage(): void {
    this.setMode('garage');
    this.placeCarAtStart();
    this.audio.update(0, 0, 0, 1, 0, false, false);
  }

  public togglePause(): void {
    if (this.mode === 'racing') {
      this.setMode('paused');
    } else if (this.mode === 'paused') {
      this.setMode('racing');
      this.lastTime = performance.now();
    }
  }

  public cycleCamera(): void {
    this.wakeIdleCinema();
    const order: CameraMode[] = ['chase', 'close', 'hood', 'cinematic'];
    const nextIdx = (order.indexOf(this.cameraMode) + 1) % order.length;
    this.cameraMode = order[nextIdx];
    this.emitTelemetry();
  }

  public resetCarToTrack(): void {
    this.wakeIdleCinema();
    const q = this.track.query(this.carPos.x, this.carPos.z);
    const s = q.sample;
    this.carPos.set(s.x, s.y + 0.06, s.z);
    this.heading = Math.atan2(s.tx, s.tz);
    this.carVel.set(0, 0, 0);
    this.carVelY = 0;
    this.airborne = false;
    this.airTime = 0;
    this.suspensionDip = 0;
    this.airPitch = 0;
    this.yawRate = 0;
    this.pitchBody = 0;
    this.rollBody = 0;
    this.sinkDepth = 0;
    this.lastSlopeX = 0;
    this.lastSlopeZ = 0;
    for (let i = 0; i < 4; i++) {
      this.wheelPrevValid[i] = false;
      this.wheelOffsetsY[i] = 0;
      this.rutRibbons[i]?.breakRibbon();
    }
    const avgY = this.sampleFourWheelTerrain(true, 0.016);
    this.groundY = avgY;
    this.carPos.y = avgY;
    this.prevGroundTarget = avgY;
    this.syncCarTransform();
  }

  private setMode(mode: GameMode): void {
    this.mode = mode;
    this.callbacks.onModeChange(mode);
    this.emitTelemetry();
  }

  private clearSkidMarks(): void {
    for (let i = 0; i < this.rutRibbons.length; i++) {
      this.rutRibbons[i].clear();
      this.wheelPrevValid[i] = false;
      this.wheelPhase[i] = 0;
    }
    this.snowField.clear(this.carPos.x, this.carPos.z);
    this.bermCellX = 999999;
    this.bermCellZ = 999999;
  }

  private placeCarAtStart(): void {
    const s = this.mode === 'garage' ? this.track.samples[2] : this.track.samples[0];
    this.carPos.set(s.x, s.y + 0.06, s.z);
    this.heading = Math.atan2(s.tx, s.tz);
    this.carVel.set(0, 0, 0);
    this.carVelY = 0;
    this.airborne = false;
    this.airTime = 0;
    this.suspensionDip = 0;
    this.airPitch = 0;
    this.yawRate = 0;
    this.pitchBody = 0;
    this.rollBody = 0;
    this.sinkDepth = 0;
    this.steerVisual = 0;
    this.lastSlopeX = 0;
    this.lastSlopeZ = 0;
    for (let i = 0; i < 4; i++) {
      this.wheelPrevValid[i] = false;
      this.wheelOffsetsY[i] = 0;
      this.rutRibbons[i]?.breakRibbon();
    }
    // Seed track hint before sampling all 4 wheels
    this.track.query(s.x, s.z);
    const avgY = this.sampleFourWheelTerrain(true, 0.016);
    this.groundY = avgY;
    this.carPos.y = avgY;
    this.prevGroundTarget = avgY;
    this.syncCarTransform();
    this.updateBermPatch();
  }

  private snapCameraImmediate(): void {
    if (this.mode === 'garage') {
      const a = this.garageOrbitAngle;
      this.camPos.set(
        this.carPos.x + Math.sin(a) * Math.cos(this.garageOrbitPitch) * this.garageOrbitDist,
        this.carPos.y + 1.15 + Math.sin(this.garageOrbitPitch) * this.garageOrbitDist,
        this.carPos.z + Math.cos(a) * Math.cos(this.garageOrbitPitch) * this.garageOrbitDist
      );
      this.camLook.set(this.carPos.x, this.carPos.y + 0.85, this.carPos.z);
    } else {
      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      this.camPos.set(this.carPos.x - sinH * 8.2, this.carPos.y + 3.4, this.carPos.z - cosH * 8.2);
      this.camLook.set(this.carPos.x + sinH * 5.0, this.carPos.y + 1.1, this.carPos.z + cosH * 5.0);
    }
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }

  private mergeInputs(): void {
    let kbSteer = 0;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) kbSteer += 1;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) kbSteer -= 1;

    const kbThrottle = this.keys.has('ArrowUp') || this.keys.has('KeyW') ? 1 : 0;
    const kbBrake = this.keys.has('ArrowDown') || this.keys.has('KeyS') ? 1 : 0;
    const kbHandbrake = this.keys.has('Space');
    const kbBoost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    const steerSrc = kbSteer !== 0
      ? kbSteer
      : this.controls.steeringMode === 'tilt'
        ? this.tiltSteer
        : this.touchSteer;

    this.input.steer = clamp(steerSrc * this.controls.steeringSensitivity, -1, 1);
    const autoGasVal = this.mode === 'racing' && this.controls.autoGas && kbBrake === 0 && this.touchBrake < 0.1 ? 1 : 0;
    this.input.throttle = Math.max(kbThrottle, this.touchThrottle, autoGasVal);
    this.input.brake = Math.max(kbBrake, this.touchBrake);
    this.input.handbrake = kbHandbrake || this.touchHandbrake;
    this.input.boost = kbBoost || this.touchBoost;
  }

  private getCarPerformanceStats() {
    const model = this.carConfig.model;
    const tune = this.carConfig.engineTune;
    const tires = this.carConfig.tires;

    let accel = model === 'alpen_gtr' ? 23.5 : model === 'tundra_xraid' ? 20.5 : 22.0;
    let maxSpeed = model === 'alpen_gtr' ? 58 : model === 'tundra_xraid' ? 51 : 54;
    if (tune === 'stage1') { accel *= 1.12; maxSpeed *= 1.07; }
    if (tune === 'stage2') { accel *= 1.24; maxSpeed *= 1.14; }

    let gripSnow = 1.0;
    let gripIce = 0.62;
    if (tires === 'ice_spikes') { gripIce = 0.90; gripSnow = 0.96; }
    else if (tires === 'snow_soft') { gripSnow = 1.12; gripIce = 0.56; }
    else { gripSnow = 1.04; gripIce = 0.74; }

    const weightTransfer = this.carConfig.suspension === 'low' ? 0.8 : this.carConfig.suspension === 'high' ? 1.25 : 1.0;
    return { accel, maxSpeed, gripSnow, gripIce, weightTransfer };
  }

  private stepPhysics(dt: number): void {
    const q = this.track.query(this.carPos.x, this.carPos.z);
    this.currentSurface = q.surface;
    this.offTrack = q.offTrack;

    const stats = this.getCarPerformanceStats();
    const fwdX = Math.sin(this.heading);
    const fwdZ = Math.cos(this.heading);
    const rightX = -fwdZ;
    const rightZ = fwdX;

    // Decompose velocity into car local frame
    let forwardVel = this.carVel.x * fwdX + this.carVel.z * fwdZ;
    let lateralVel = this.carVel.x * rightX + this.carVel.z * rightZ;
    const speed = Math.hypot(this.carVel.x, this.carVel.z);

    // Boost logic (charges when drifting, plus slow passive recharge in free roam!)
    const isFreeRoam = this.raceType === 'free_roam';
    const wantsBoost = this.input.boost && this.boostCharge > 0.04 && this.input.throttle > 0.1;
    this.boosting = wantsBoost;
    if (wantsBoost) {
      this.boostCharge = Math.max(0, this.boostCharge - dt * (isFreeRoam ? 0.22 : 0.34));
    } else if (isFreeRoam) {
      this.boostCharge = Math.min(1, this.boostCharge + dt * 0.055);
    }

    // Surface grip & drag
    const preSlip = !this.airborne && speed > 5.0
      ? Math.abs(Math.atan2(lateralVel, Math.max(2.5, Math.abs(forwardVel))))
      : 0;
    const isCounterSteering = this.input.steer * lateralVel < -0.15;

    // Smooth WRC drift state: kicks in quickly on handbrake or sharp turn, stays buttery on throttle
    const wantsDriftKick =
      !this.airborne &&
      speed > 9.5 &&
      (this.input.handbrake || (Math.abs(this.input.steer) > 0.35 && speed > 13.5) || (preSlip > 0.16 && this.input.throttle > 0.25));
    this.driftState = THREE.MathUtils.damp(
      this.driftState,
      wantsDriftKick ? 1.0 : 0.0,
      this.input.handbrake ? 11.0 : wantsDriftKick ? 5.2 : 3.2,
      dt
    );

    let grip = stats.gripSnow * (this.track.isSummer ? 5.65 : 6.0);
    let drag = this.track.isSummer ? 0.34 : 0.36;
    if (q.surface === 'water') {
      // Realistic shallow water hydrodynamic drag & lower wet traction
      grip = stats.gripSnow * 3.85;
      drag = isFreeRoam ? 1.35 : 1.75;
    } else if (q.surface === 'ice') {
      grip = stats.gripIce * 3.6;
      drag = 0.22;
    } else if (q.surface === 'deep_snow') {
      grip = stats.gripSnow * (this.track.isSummer ? 4.9 : 4.5);
      drag = this.track.isSummer ? (isFreeRoam ? 0.72 : 1.08) : isFreeRoam ? 0.80 : 1.38;
    }
    // Dynamic drift grip relaxation so sweeping power-slides feel effortless to hold!
    if (this.driftState > 0.05 && this.input.throttle > 0.15) {
      const slideGripMult = isCounterSteering ? 0.34 : 0.44;
      grip *= THREE.MathUtils.lerp(1.0, slideGripMult, this.driftState);
      drag *= THREE.MathUtils.lerp(1.0, 0.72, this.driftState);
    }
    if (this.input.handbrake) {
      grip *= 0.22;
      drag += 0.42;
    }

    // Throttle / Brake / Reverse & Slope gravity (reduced control mid-air!)
    const boostMult = wantsBoost ? 1.42 : 1.0;
    const effMax = stats.maxSpeed * (wantsBoost ? 1.24 : 1.0);
    const controlAuthority = this.airborne ? 0.14 : 1.0;
    if (!this.airborne) {
      // Real longitudinal hill gravity (uses accurate 4-wheel slope when available!)
      const slopeFwd = this.wheelFwdSlope !== 0 ? this.wheelFwdSlope : q.slopeX * fwdX + q.slopeZ * fwdZ;
      forwardVel -= slopeFwd * 9.8 * 0.85 * dt;
      // Subtle sideways gravity pull on steep side-slopes (local +X is left, right vector is -X)
      lateralVel += this.wheelXSlope * 9.8 * 0.28 * dt;
    }
    if (this.input.throttle > 0.01) {
      forwardVel += this.input.throttle * stats.accel * boostMult * controlAuthority * dt;
      // Powerslide corner-exit drive: holding gas sideways pushes the car gracefully through the arc!
      if (!this.airborne && this.driftState > 0.2 && preSlip > 0.15 && preSlip < 1.15) {
        forwardVel += this.input.throttle * 4.4 * this.driftState * dt;
      }
    }
    if (this.input.brake > 0.01) {
      if (forwardVel > 2.2) {
        forwardVel -= this.input.brake * 31.0 * controlAuthority * dt;
      } else {
        forwardVel -= this.input.brake * 14.0 * controlAuthority * dt;
      }
    }

    // Natural drag & clamp speed (minimal air drag mid-jump so momentum carries cleanly)
    const activeDrag = this.airborne ? 0.08 : drag;
    forwardVel *= Math.exp(-activeDrag * dt);
    if (forwardVel > effMax) forwardVel = THREE.MathUtils.lerp(forwardVel, effMax, 1 - Math.exp(-4 * dt));
    if (forwardVel < -14) forwardVel = -14;

    // Steering response with WRC Scandinavian-flick agility & counter-steer sweet-spot stability
    const speedFactor = clamp(Math.abs(forwardVel) / 9.5, 0.0, 1.0);
    const reverseSign = forwardVel >= -0.4 ? 1 : -1;
    let yawMult = this.input.handbrake ? 3.05 : 2.18;
    if (this.driftState > 0.25 && !this.input.handbrake) {
      yawMult = isCounterSteering ? 2.42 : 2.34;
    }
    let targetYaw =
      this.input.steer *
      yawMult *
      speedFactor *
      (1.0 - clamp(Math.abs(forwardVel) / 92, 0, 0.30)) *
      reverseSign *
      (this.airborne ? 0.2 : 1.0);

    // Gentle counter-steer yaw stabilizer: holds dramatic 28°-55° drifts smoothly without accidental spinouts
    if (!this.airborne && preSlip > 0.26 && this.input.throttle > 0.2 && !this.input.handbrake) {
      const slideSign = Math.sign(lateralVel); // +1 when sliding right (turned left)
      if (preSlip > 0.88 && this.input.steer * slideSign > 0) {
        // Prevent over-rotation past ~50 deg when player keeps cranking into the slide
        targetYaw *= 0.45;
      } else if (Math.abs(this.input.steer) < 0.12 && this.input.throttle > 0.35) {
        // Smooth self-centering trail hold if player feathers gas without steering
        targetYaw -= slideSign * 0.42 * clamp(preSlip, 0, 0.9);
      }
    }

    this.yawRate = THREE.MathUtils.damp(this.yawRate, targetYaw, this.input.handbrake ? 11.0 : 8.8, dt);
    this.heading += this.yawRate * dt;

    // Apply lateral snow/ice friction + TRUE rear-end slide bias (fixed sign: += steer kicks tail out!)
    if (!this.airborne) {
      lateralVel *= Math.exp(-grip * dt);
      if (Math.abs(this.input.steer) > 0.32 && forwardVel > 11.5) {
        const surfaceKick = q.surface === 'water' ? 5.8 : q.surface === 'ice' ? 6.8 : q.surface === 'deep_snow' ? 4.4 : 4.9;
        const hbBonus = this.input.handbrake ? 1.55 : 1.0;
        const speedNorm = clamp(forwardVel / 25, 0.45, 1.55);
        lateralVel += this.input.steer * surfaceKick * hbBonus * dt * speedNorm;
      }
      // Keep max sideways velocity capped smoothly so huge slides feel controllable and cinematic
      const maxLat = Math.max(12, Math.abs(forwardVel) * 1.15);
      lateralVel = clamp(lateralVel, -maxLat, maxLat);
    }

    // Recombine world velocity using updated heading
    const nfx = Math.sin(this.heading);
    const nfz = Math.cos(this.heading);
    const nrx = -nfz;
    const nrz = nfx;
    this.carVel.set(nfx * forwardVel + nrx * lateralVel, 0, nfz * forwardVel + nrz * lateralVel);

    // Integrate horizontal position
    this.carPos.x += this.carVel.x * dt;
    this.carPos.z += this.carVel.z * dt;

    // Boundary pushback: full 720m valley exploration in free_roam vs track corridor in race modes
    const postQ = this.track.query(this.carPos.x, this.carPos.z);
    if (this.raceType === 'free_roam') {
      const distFromOrigin = Math.hypot(this.carPos.x, this.carPos.z);
      const wr = this.track.worldRadius;
      if (distFromOrigin > wr && distFromOrigin > 0.01) {
        const nx = this.carPos.x / distFromOrigin;
        const nz = this.carPos.z / distFromOrigin;
        this.carPos.x = nx * wr;
        this.carPos.z = nz * wr;
        const outDot = this.carVel.x * nx + this.carVel.z * nz;
        if (outDot > 0) {
          this.carVel.x -= outDot * nx * 1.35;
          this.carVel.z -= outDot * nz * 1.35;
          this.carVel.multiplyScalar(0.84);
          this.screenShake = Math.max(this.screenShake, 0.18);
        }
      }
    } else {
      const maxOffset = postQ.roadWidth * 0.5 + 9.5;
      if (Math.abs(postQ.signedOffset) > maxOffset) {
        const sign = Math.sign(postQ.signedOffset);
        const excess = Math.abs(postQ.signedOffset) - maxOffset;
        this.carPos.x -= postQ.sample.rx * sign * excess * 0.65;
        this.carPos.z -= postQ.sample.rz * sign * excess * 0.65;
        this.carVel.multiplyScalar(0.86);
        this.screenShake = Math.max(this.screenShake, 0.2);
      }
    }

    // Realistic Tree / Rock / Cabin / Wooden Guardrail Crash Response
    if (this.impactSfxCooldown > 0) this.impactSfxCooldown = Math.max(0, this.impactSfxCooldown - dt);
    this.crashPitch = THREE.MathUtils.damp(this.crashPitch, 0, 9.0, dt);
    this.crashRoll = THREE.MathUtils.damp(this.crashRoll, 0, 8.5, dt);
    this.impactFlash = Math.max(0, this.impactFlash - dt * 2.8);

    this.refreshNearbyColliders();
    for (let i = 0; i < this.nearbyColliders.length; i++) {
      const col = this.nearbyColliders[i];
      const dx = this.carPos.x - col.x;
      const dz = this.carPos.z - col.z;
      const minD = col.radius + (col.kind === 'fence' ? 0.65 : 1.15);
      const d2 = dx * dx + dz * dz;
      if (d2 < minD * minD && d2 > 0.0001) {
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const nz = dz / d;
        this.carPos.x = col.x + nx * minD;
        this.carPos.z = col.z + nz * minD;
        const dot = this.carVel.x * nx + this.carVel.z * nz;
        if (dot < 0) {
          const isFence = col.kind === 'fence';
          const isHard = col.kind === 'rock' || col.kind === 'cabin';
          const impact = Math.min(1, Math.abs(dot) / 24);
          // Rebound along normal + preserve tangential sliding on glancing guardrail scrapes
          const bounce = isFence ? 1.18 : isHard ? 1.48 : 1.38;
          this.carVel.x -= bounce * dot * nx;
          this.carVel.z -= bounce * dot * nz;
          this.carVel.multiplyScalar(isFence ? 0.82 : isHard ? 0.60 : 0.66);

          // Local impact direction relative to car frame (+Z forward, +X left)
          const hitFwd = -nx * nfx - nz * nfz; // +1 = frontal crash, -1 = rear hit
          const hitLeft = -nx * nrx - nz * nrz; // +1 = hit on left flank, -1 = hit on right

          // Realistic off-center angular yaw twist on glancing hits
          const yawKick = hitLeft * (0.65 + impact * 2.1) * (hitFwd >= 0 ? 1 : -1) * (isFence ? 0.6 : 1.0);
          this.yawRate = clamp(this.yawRate + yawKick, -5.5, 5.5);

          // Directional spring chassis recoil (nose dives on frontal smash, body leans on side impact!)
          this.crashPitch = clamp(this.crashPitch + hitFwd * (0.045 + impact * 0.115), -0.14, 0.14);
          this.crashRoll = clamp(this.crashRoll - hitLeft * (0.055 + impact * 0.145), -0.18, 0.18);
          this.suspensionDip = Math.max(this.suspensionDip, 0.04 + impact * (isFence ? 0.07 : 0.16));

          this.screenShake = Math.max(this.screenShake, 0.25 + impact * (isFence ? 0.34 : 0.62));
          if (impact > 0.22) {
            this.impactFlash = Math.max(this.impactFlash, clamp(impact * (isFence ? 0.55 : 0.95), 0.15, 0.85));
          }

          // Sparks & material-matched debris burst at contact point
          if (this.graphics.particles && impact > 0.08) {
            const hitX = col.x + nx * col.radius;
            const hitZ = col.z + nz * col.radius;
            this.emitCrashDebris(hitX, this.carPos.y + 0.65, hitZ, nx, nz, col.kind, impact);
          }

          if (this.impactSfxCooldown <= 0) {
            this.audio.playImpact(impact * (isFence ? 0.72 : 1.05));
            this.impactSfxCooldown = isFence ? 0.14 : 0.09;
            if (this.controls.haptics) navigator.vibrate?.(Math.round(16 + impact * 34));
          }
        }
      }
    }

    // Cache slope from postQ & sample all 4 exact wheel snow/road heights for realistic chassis tilt + suspension!
    this.lastSlopeX = postQ.slopeX;
    this.lastSlopeZ = postQ.slopeZ;
    const fourWheelAvgY = this.sampleFourWheelTerrain(false, dt);

    // Realistic airborne gravity, crest launch & suspension landing physics
    const targetSink =
      postQ.surface === 'water'
        ? 0.055
        : this.track.isSummer
          ? postQ.surface === 'deep_snow' ? 0.014 : 0.004
          : postQ.surface === 'deep_snow' ? 0.092 : postQ.surface === 'packed' ? 0.036 : 0.0;
    this.sinkDepth = THREE.MathUtils.damp(this.sinkDepth, this.airborne ? 0.0 : targetSink, 10, dt);
    const groundTarget = fourWheelAvgY - this.sinkDepth;
    const groundSlopeVy = clamp((groundTarget - this.prevGroundTarget) / Math.max(0.008, dt), -30, 18);
    this.prevGroundTarget = groundTarget;

    if (!this.airborne) {
      const dropGap = this.carPos.y - groundTarget;
      const crestLaunch = speed > 13 && groundSlopeVy < -3.8 && this.carVelY >= -2.5;
      if ((dropGap > 0.14 && speed > 7) || crestLaunch) {
        this.airborne = true;
        this.airTime = 0;
        this.carVelY = Math.max(this.carVelY, crestLaunch ? clamp(this.carVelY, 0.2, 10.5) : 0.0);
        for (let i = 0; i < 4; i++) {
          this.wheelPrevValid[i] = false;
          this.rutRibbons[i]?.breakRibbon();
        }
      } else {
        this.groundY = groundTarget;
        this.carPos.y = groundTarget;
        this.carVelY = clamp(groundSlopeVy, -2.5, 11.5);
        this.airPitch = THREE.MathUtils.damp(this.airPitch, 0, 8.5, dt);
      }
    }

    if (this.airborne) {
      this.airTime += dt;
      this.carVelY -= 21.5 * dt;
      this.carPos.y += this.carVelY * dt;
      const flightPitch = clamp(-Math.atan2(this.carVelY, Math.max(10, speed)), -0.26, 0.24);
      this.airPitch = THREE.MathUtils.damp(this.airPitch, flightPitch, 5.2, dt);

      if (this.carPos.y <= groundTarget && this.carVelY <= 0) {
        const impactSpeed = -this.carVelY;
        this.carPos.y = groundTarget;
        this.groundY = groundTarget;
        this.carVelY = 0;
        this.airborne = false;
        const wasJump = this.airTime > 0.14 || impactSpeed > 2.2;
        this.airTime = 0;
        if (wasJump) {
          this.suspensionDip = clamp(impactSpeed * 0.026, 0.03, 0.19);
          this.screenShake = Math.max(this.screenShake, clamp(impactSpeed * 0.036, 0.1, 0.55));
          this.audio.playImpact(clamp((impactSpeed - 1.8) / 11, 0.14, 0.85));
          if (this.controls.haptics && impactSpeed > 3.5) {
            navigator.vibrate?.(Math.round(clamp(impactSpeed * 3.2, 12, 34)));
          }
          if (this.graphics.particles && impactSpeed > 2.5) {
            const burst = Math.min(10, 6 + Math.floor(impactSpeed * 0.4));
            for (let b = 0; b < burst; b++) {
              this.emitWheelSpray(Math.max(speed, 16), 1.55, postQ.surface === 'ice');
            }
          }
        }
      }
    }

    this.suspensionDip = THREE.MathUtils.damp(this.suspensionDip, 0, 9.5, dt);
    if (!this.airborne) {
      this.carPos.y = this.groundY;
    }

    // Weight transfer body pitch & roll
    const accelG = (speed - this.prevSpeed) / Math.max(0.008, dt);
    this.prevSpeed = speed;
    const targetPitch = this.airborne ? 0 : clamp(-accelG * 0.0038 * stats.weightTransfer, -0.075, 0.075);
    const targetRoll = this.airborne ? 0 : clamp(-lateralVel * 0.011 * stats.weightTransfer, -0.11, 0.11);
    this.pitchBody = THREE.MathUtils.damp(this.pitchBody, targetPitch, 9.5, dt);
    this.rollBody = THREE.MathUtils.damp(this.rollBody, targetRoll, 10.5, dt);

    // Drift detection, combo chaining (x1..x5) & nitro recharge
    const slipAngle = !this.airborne && speed > 4.5 ? Math.abs(Math.atan2(lateralVel, Math.max(2, Math.abs(forwardVel)))) : 0;
    this.driftAngleDeg = Math.round(THREE.MathUtils.radToDeg(slipAngle));
    const drifting = !this.airborne && speed > 7.5 && slipAngle > 0.16;

    // Dramatic exhaust pop on boost, high-RPM lift, OR big drift transitions
    if (
      this.boosting ||
      (this.input.throttle < 0.1 && speed > 24 && Math.random() < dt * 3.8) ||
      (drifting && this.driftAngleDeg > 32 && Math.random() < dt * 4.5)
    ) {
      this.exhaustPop = this.boosting ? 0.88 + Math.random() * 0.12 : 0.72 + Math.random() * 0.25;
    } else {
      this.exhaustPop = Math.max(0, this.exhaustPop - dt * 5.2);
    }

    if (drifting) {
      this.driftGraceTimer = 1.35;
      this.driftChainTime += dt;
      const nextCombo = Math.min(5, 1 + Math.floor(this.driftChainTime / 2.2));
      if (nextCombo > this.lastComboTier) {
        this.lastComboTier = nextCombo;
        if (this.controls.haptics) navigator.vibrate?.(10);
      }
      this.driftCombo = nextCombo;
      const rate = this.driftAngleDeg * speed * 0.18 * this.driftCombo;
      this.activeDrift += rate * dt;
      this.boostCharge = Math.min(1, this.boostCharge + dt * 0.18 * clamp(slipAngle / 0.55, 0.5, 1.5));
    } else if (this.activeDrift > 0) {
      this.driftGraceTimer -= dt;
      if (this.driftGraceTimer <= 0) {
        if (this.activeDrift >= 20) {
          this.driftScore += Math.round(this.activeDrift);
        }
        this.activeDrift = 0;
        this.driftCombo = 1;
        this.driftChainTime = 0;
        this.lastComboTier = 1;
      }
    }

    // Idle showcase camera timer (triggers smoothly after 4.5s parked with no inputs)
    const hasDrivingInput =
      Math.abs(this.input.steer) > 0.05 ||
      this.input.throttle > 0.05 ||
      this.input.brake > 0.05 ||
      this.input.handbrake ||
      this.input.boost;
    if (this.mode === 'racing' && !this.airborne && speed < 1.0 && !hasDrivingInput) {
      this.idleTimer += dt;
      if (this.idleTimer >= 4.5) {
        if (!this.idleCinemaActive) {
          this.idleCinemaActive = true;
          this.idleCinemaTime = 0;
        }
        this.idleCinemaTime += dt;
      }
    } else if (this.idleTimer > 0 || this.idleCinemaActive) {
      this.idleTimer = 0;
      this.idleCinemaActive = false;
    }

    // Wheel visual animation (snappier front counter-steer angle during drifts!)
    const visualSteer = this.input.steer * (drifting ? 0.62 : 0.52);
    this.steerVisual = THREE.MathUtils.damp(this.steerVisual, visualSteer, 13, dt);
    this.wheelSpin += forwardVel * dt * 2.55;

    // Emit snow / warm gravel dust / water splash rooster-tail particles, live river wake & 4-wheel ruts
    const inWater = !this.airborne && postQ.surface === 'water';
    if (inWater && this.track.isSummer) {
      const enteredWater = !this.wasInWater;
      if (enteredWater && speed > 3.0) {
        this.wakeField.stampCarWake(this.carPos.x, this.carPos.z, this.heading, speed, drifting, true);
        this.spawnSplashRing(this.carPos.x, this.carPos.z, 1.35, 1.15);
        this.screenShake = Math.max(this.screenShake, clamp(speed / 45, 0.12, 0.35));
        this.audio.playImpact(clamp(speed / 42, 0.18, 0.55));
        if (this.graphics.particles) {
          const burst = Math.min(12, 6 + Math.floor(speed * 0.25));
          for (let i = 0; i < burst; i++) {
            this.emitWheelSpray(Math.max(speed, 14), 1.9, false);
          }
        }
      } else if (speed > 1.2) {
        this.wakeField.stampCarWake(this.carPos.x, this.carPos.z, this.heading, speed, drifting, false);
        this.splashRingAccum += dt * clamp(speed / 11, 0.4, 2.2);
        if (this.splashRingAccum >= 0.48) {
          this.splashRingAccum = 0;
          this.spawnSplashRing(this.carPos.x, this.carPos.z, 1.05, 0.92);
        }
      }
    }
    this.wasInWater = inWater;

    if (!this.airborne) {
      const sprayKind: 'snow' | 'dust' | 'water' =
        postQ.surface === 'water' ? 'water' : this.track.isSummer ? 'dust' : 'snow';
      if (sprayKind !== this.lastSprayKind) {
        this.lastSprayKind = sprayKind;
        this.sprayMat.color.setHex(
          sprayKind === 'water' ? 0xdcf6ff : sprayKind === 'dust' ? 0xc8ab7e : 0xeaf4ff
        );
      }
      if (this.graphics.particles && speed > 4.5) {
        const isWater = postQ.surface === 'water';
        const driftPlumeBonus = drifting ? (this.driftAngleDeg > 34 ? 4 : 3) : 1;
        const sprayRate = isWater
          ? Math.min(8, driftPlumeBonus + 4)
          : driftPlumeBonus + (q.surface === 'deep_snow' && !this.track.isSummer ? 2 : 0);
        const sprayIntensity = isWater
          ? clamp(1.45 + speed / 32, 1.45, 2.35)
          : drifting ? clamp(1.3 + this.driftAngleDeg / 55, 1.35, 2.2) : 0.72;
        for (let i = 0; i < sprayRate; i++) {
          this.emitWheelSpray(speed, sprayIntensity, q.surface === 'ice');
        }
      }
      if (speed > 1.2 && postQ.surface !== 'water') {
        this.updateWheelRuts(postQ.surface, drifting, postQ.slopeX, postQ.slopeZ);
      }
    }

    // Track total exploration distance & top speed
    this.distanceM += speed * dt;
    const liveKmh = Math.round(speed * 3.6);
    if (liveKmh > this.maxSpeedKmh) this.maxSpeedKmh = liveKmh;

    // Transient HUD alert timers
    if (this.goFlashTimer > 0) this.goFlashTimer = Math.max(0, this.goFlashTimer - dt);
    if (this.checkpointFlashTimer > 0) this.checkpointFlashTimer = Math.max(0, this.checkpointFlashTimer - dt);
    if (this.lapFlashTimer > 0) this.lapFlashTimer = Math.max(0, this.lapFlashTimer - dt);

    if (this.raceType === 'free_roam') {
      // Open world mode: no wrong-way nagging, no forced checkpoints, no turn callouts off-road
      this.wrongWay = false;
      this.turnHint = 'none';
      this.turnDistanceM = 0;
      this.raceTimeMs += dt * 1000;
      this.lastSampleProgress = postQ.sample.t;
    } else {
      // Wrong-way check
      const dotDir = nfx * postQ.sample.tx + nfz * postQ.sample.tz;
      this.wrongWay = speed > 5 && dotDir < -0.45;

      // Upcoming WRC co-driver pace-note lookahead
      const samples = this.track.samples;
      const sCount = samples.length;
      if (sCount > 24 && !this.wrongWay) {
        const baseIdx = Math.floor(postQ.sample.t * sCount) % sCount;
        const sNow = samples[baseIdx];
        let maxAbsAngle = 0;
        let signedAngle = 0;
        let peakOffset = 0;
        const lookMax = Math.min(26, Math.max(12, Math.round(10 + speed * 0.36)));
        for (let step = 4; step <= lookMax; step += 2) {
          const sAhead = samples[(baseIdx + step) % sCount];
          const cross = sNow.tx * sAhead.tz - sNow.tz * sAhead.tx;
          const dot = sNow.tx * sAhead.tx + sNow.tz * sAhead.tz;
          const ang = Math.atan2(cross, dot);
          const absA = Math.abs(ang);
          if (absA > maxAbsAngle) {
            maxAbsAngle = absA;
            signedAngle = ang;
            peakOffset = step;
          }
        }
        if (maxAbsAngle >= 0.42) {
          this.turnHint = signedAngle > 0 ? 'sharp_right' : 'sharp_left';
          this.turnDistanceM = Math.round(peakOffset * 4.2);
        } else if (maxAbsAngle >= 0.22) {
          this.turnHint = signedAngle > 0 ? 'right' : 'left';
          this.turnDistanceM = Math.round(peakOffset * 4.2);
        } else {
          this.turnHint = 'none';
          this.turnDistanceM = 0;
        }
      } else {
        this.turnHint = 'none';
        this.turnDistanceM = 0;
      }

      // Checkpoint & Lap tracking
      this.raceTimeMs += dt * 1000;
      const cp = this.track.checkpoints[this.nextCheckpoint];
      if (cp) {
        const dCp = Math.hypot(this.carPos.x - cp.pos.x, this.carPos.z - cp.pos.z);
        if (dCp < postQ.roadWidth * 1.15) {
          this.nextCheckpoint++;
          this.checkpointFlashTimer = 1.1;
          this.audio.playCheckpoint();
          if (this.controls.haptics) navigator.vibrate?.(12);
        }
      }
      // Finish line crossing (all checkpoints cleared & wrapping t from >0.82 to <0.18)
      const curProgress = postQ.sample.t;
      if (
        this.nextCheckpoint >= this.track.checkpoints.length &&
        this.lastSampleProgress > 0.82 &&
        curProgress < 0.18
      ) {
        const lapDuration = this.raceTimeMs - this.lapStartMs;
        this.lastLapMs = lapDuration;
        this.lapStartMs = this.raceTimeMs;
        const isBestThisRun = this.bestLapMs === null || lapDuration < this.bestLapMs;
        if (isBestThisRun) {
          this.bestLapMs = lapDuration;
        }
        if (this.storedBestLap === null || lapDuration < this.storedBestLap) {
          this.newRecord = true;
        }
        this.nextCheckpoint = 0;
        this.lapFlashTimer = 1.85;
        this.audio.playLapComplete(this.newRecord || isBestThisRun);
        if (this.controls.haptics) navigator.vibrate?.([20, 30, 30]);

        if (this.lap >= this.totalLaps) {
          if (this.activeDrift >= 20) this.driftScore += Math.round(this.activeDrift);
          this.activeDrift = 0;
          this.setMode('finished');
        } else {
          this.lap++;
        }
      }
      this.lastSampleProgress = curProgress;
    }

    // Gear, RPM & procedural audio
    const kmh = speed * 3.6;
    const gear = forwardVel < -1.0 ? -1 : kmh < 22 ? 1 : kmh < 52 ? 2 : kmh < 84 ? 3 : kmh < 118 ? 4 : kmh < 156 ? 5 : 6;
    const gearMin = [0, 0, 20, 48, 80, 114, 152][Math.max(1, gear)];
    const gearMax = [1, 28, 58, 92, 128, 168, 225][Math.max(1, gear)];
    const baseRpm = clamp((kmh - gearMin) / Math.max(10, gearMax - gearMin), 0.12, 0.98);
    const rpm = clamp(speed < 2.2 ? Math.max(baseRpm, 0.12 + this.input.throttle * 0.48) : baseRpm, 0.12, 0.99);
    this.audio.update(
      rpm,
      clamp(speed / 56, 0, 1),
      clamp(slipAngle / 0.65, 0, 1),
      gear,
      this.input.throttle,
      this.boosting,
      true,
      postQ.surface,
      this.track.isSummer
    );

    // Update car visual feedback
    this.car.setBrakeLight(this.input.brake > 0.1 || this.input.handbrake);
    this.car.setExhaustFlame(this.exhaustPop);
    this.syncCarTransform();
  }

  private sampleFourWheelTerrain(snap: boolean, dt: number): number {
    const offs = this.car.wheelLocalOffsets;
    if (offs.length < 4) return this.groundY;

    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    let sumY = 0;

    for (let i = 0; i < 4; i++) {
      const lx = offs[i].x;
      const lz = offs[i].z;
      const wx = this.carPos.x + lx * cosH + lz * sinH;
      const wz = this.carPos.z - lx * sinH + lz * cosH;
      const h = this.track.queryHeightFast(wx, wz).height;
      this.wheelHeights[i] = h;
      sumY += h;
    }

    const avgH = sumY * 0.25;
    // [FL, FR, RL, RR]: local +Z is forward, local +X is left in car frame
    const frontAvg = (this.wheelHeights[0] + this.wheelHeights[1]) * 0.5;
    const rearAvg = (this.wheelHeights[2] + this.wheelHeights[3]) * 0.5;
    const posXAvg = (this.wheelHeights[1] + this.wheelHeights[3]) * 0.5;
    const negXAvg = (this.wheelHeights[0] + this.wheelHeights[2]) * 0.5;

    const spanZ = Math.max(0.5, offs[0].z - offs[2].z);
    const spanX = Math.max(0.5, offs[1].x - offs[0].x);
    const fwdSlope = clamp((frontAvg - rearAvg) / spanZ, -0.95, 0.95);
    const xSlope = clamp((posXAvg - negXAvg) / spanX, -0.85, 0.85);
    this.wheelFwdSlope = fwdSlope;
    this.wheelXSlope = xSlope;

    if (!this.airborne || snap) {
      // Exact orthonormal 3D basis aligning chassis, wheels & contact shadow to real snow slope
      this.tiltZAxis.set(0, fwdSlope, 1).normalize();
      this.tiltXAxis.set(1, xSlope, 0).normalize();
      this.tiltYAxis.crossVectors(this.tiltZAxis, this.tiltXAxis).normalize();
      this.tiltXAxis.crossVectors(this.tiltYAxis, this.tiltZAxis).normalize();
      this.tiltMatrix.makeBasis(this.tiltXAxis, this.tiltYAxis, this.tiltZAxis);
      this.targetTiltQuat.setFromRotationMatrix(this.tiltMatrix);

      if (snap) {
        this.tiltQuat.copy(this.targetTiltQuat);
      } else {
        const blend = 1 - Math.exp(-15 * dt);
        this.tiltQuat.slerp(this.targetTiltQuat, blend);
      }
    } else {
      // Relax terrain tilt slowly in mid-air while flight pitch drives the jump arc
      this.tiltQuat.slerp(this.identityQuat, 1 - Math.exp(-1.9 * dt));
    }

    // Independent per-wheel vertical suspension travel over uneven snow drifts & full droop mid-air
    for (let i = 0; i < 4; i++) {
      let targetDY = 0;
      if (this.airborne) {
        targetDY = -0.13;
      } else {
        const planeY = avgH + offs[i].x * xSlope + offs[i].z * fwdSlope;
        targetDY = clamp(this.wheelHeights[i] - planeY, -0.17, 0.19);
      }
      this.wheelOffsetsY[i] = snap
        ? targetDY
        : THREE.MathUtils.damp(this.wheelOffsetsY[i], targetDY, this.airborne ? 8 : 18, dt);
    }

    return avgH;
  }

  private syncCarTransform(): void {
    this.car.root.position.copy(this.carPos);
    this.car.root.rotation.set(0, this.heading, 0);

    // Unified slope tilt for chassis, all 4 wheels, headlights & contact shadow
    this.car.tiltGroup.quaternion.copy(this.tiltQuat);

    // Body weight transfer, jump flight arc, crash recoil & landing compression
    this.car.bodyGroup.position.y = -this.suspensionDip;
    this.car.bodyGroup.rotation.set(
      this.pitchBody + this.airPitch + this.crashPitch,
      0,
      this.rollBody + this.crashRoll
    );

    // Independent vertical wheel suspension travel
    for (let i = 0; i < this.car.wheelMounts.length; i++) {
      this.car.wheelMounts[i].position.y = this.car.wheelBaseY[i] + this.wheelOffsetsY[i];
    }

    // Wheel steering & spin
    this.car.wheelPivots.forEach((p) => {
      p.rotation.y = this.steerVisual;
    });
    this.car.wheels.forEach((w, idx) => {
      w.rotation.x = idx % 2 === 0 ? -this.wheelSpin : this.wheelSpin;
    });
  }

  private emitWheelSpray(speed: number, intensity: number, isIce: boolean): void {
    const idx = this.sprayCursor;
    this.sprayCursor = (this.sprayCursor + 1) % this.sprayCount;

    const side = Math.random() < 0.5 ? -0.92 : 0.92;
    const back = Math.random() < 0.3 ? 1.1 : -1.45;
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);

    this.sprayPos[idx * 3] = this.carPos.x + cosH * side + sinH * back + (Math.random() - 0.5) * 0.45;
    this.sprayPos[idx * 3 + 1] = this.carPos.y + 0.28 + Math.random() * 0.2;
    this.sprayPos[idx * 3 + 2] = this.carPos.z - sinH * side + cosH * back + (Math.random() - 0.5) * 0.45;

    const lift = isIce ? 2.1 : 3.2;
    this.sprayVel[idx * 3] = -this.carVel.x * 0.25 + (Math.random() - 0.5) * 3.2 * intensity;
    this.sprayVel[idx * 3 + 1] = (lift + Math.random() * 2.8) * intensity * clamp(speed / 28, 0.4, 1.3);
    this.sprayVel[idx * 3 + 2] = -this.carVel.z * 0.25 + (Math.random() - 0.5) * 3.2 * intensity;
    this.sprayLife[idx] = 0.45 + Math.random() * 0.42;
    this.sprayDirty = true;
  }

  private refreshNearbyColliders(): void {
    const dx = this.carPos.x - this.lastColCacheX;
    const dz = this.carPos.z - this.lastColCacheZ;
    if (dx * dx + dz * dz < 144) return; // Refresh only after car moves > 12m
    this.lastColCacheX = this.carPos.x;
    this.lastColCacheZ = this.carPos.z;
    const all = this.track.colliders;
    const nearby: BuiltTrack['colliders'] = [];
    const r2 = 38 * 38;
    for (let i = 0; i < all.length; i++) {
      const col = all[i];
      const cx = col.x - this.carPos.x;
      const cz = col.z - this.carPos.z;
      if (cx * cx + cz * cz < r2) {
        nearby.push(col);
      }
    }
    this.nearbyColliders = nearby;
  }

  private isWheelBlockedByBarrier(wx: number, wz: number): boolean {
    const cols = this.nearbyColliders;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const pad = col.kind === 'fence' ? 0.55 : col.kind === 'cabin' ? 0.4 : 0.35;
      const r = col.radius + pad;
      const dx = wx - col.x;
      const dz = wz - col.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private updateBermPatch(): void {
    if (this.track.isSummer || this.airborne) return;
    const cx = Math.floor(this.carPos.x / this.bermStep);
    const cz = Math.floor(this.carPos.z / this.bermStep);
    if (cx === this.bermCellX && cz === this.bermCellZ) return;
    this.bermCellX = cx;
    this.bermCellZ = cz;

    const baseX = cx * this.bermStep;
    const baseZ = cz * this.bermStep;
    const half = this.bermSpan * 0.5;
    const segs = this.bermSegs;
    const pos = this.bermGeo.attributes.position as THREE.BufferAttribute;
    const valid = this.bermValidAttr.array as Float32Array;
    const cols = segs + 1;

    let idx = 0;
    for (let r = 0; r <= segs; r++) {
      const wz = baseZ - half + r * this.bermStep;
      for (let c = 0; c <= segs; c++) {
        const wx = baseX - half + c * this.bermStep;
        const qh = this.track.queryHeightFast(wx, wz);
        pos.setXYZ(idx, wx, qh.height, wz);
        valid[idx] = qh.isIce ? 0.0 : 1.0;
        idx++;
      }
    }
    if (idx !== cols * cols) this.bermValidAttr.needsUpdate = true;
    pos.needsUpdate = true;
    this.bermValidAttr.needsUpdate = true;
  }

  private updateWheelRuts(
    _surface: 'packed' | 'ice' | 'deep_snow' | 'water',
    drifting: boolean,
    _slopeX: number,
    _slopeZ: number
  ): void {
    if (this.rutRibbons.length < 4) return;
    const isSummer = this.track.isSummer;

    // Keep world-snapped snow deformation window & 3D raised berm grid locked to the car (winter only)
    if (!isSummer) {
      this.snowField.recenter(this.carPos.x, this.carPos.z);
      this.updateBermPatch();
    }

    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    const trackHalfW = 0.99; // Matches wheel track width
    const wbHalfL = 1.32;

    // [FL, FR, RL, RR]
    const offsets: ReadonlyArray<[number, number]> = [
      [-trackHalfW, wbHalfL],
      [trackHalfW, wbHalfL],
      [-trackHalfW, -wbHalfL],
      [trackHalfW, -wbHalfL],
    ];

    for (let i = 0; i < 4; i++) {
      const side = offsets[i][0];
      const fwd = offsets[i][1];
      const wx = this.carPos.x + cosH * side + sinH * fwd;
      const wz = this.carPos.z - sinH * side + cosH * fwd;

      // Never carve or draw tracks underneath/through fences, rocks, trees, or cabins
      if (this.isWheelBlockedByBarrier(wx, wz)) {
        this.wheelPrevValid[i] = false;
        this.rutRibbons[i].breakRibbon();
        continue;
      }

      // Per-wheel exact terrain query (no shared center-car height floating on slopes/crowns!)
      const wq = this.track.query(wx, wz);
      if (wq.surface === 'water') {
        this.wheelPrevValid[i] = false;
        this.rutRibbons[i].breakRibbon();
        continue;
      }
      const isIce = wq.surface === 'ice';
      const isDeep = wq.surface === 'deep_snow';
      const rutHalfW = (isDeep ? 0.31 : drifting ? 0.27 : 0.22) * (i >= 2 && drifting ? 1.18 : 1.0);
      const depth = isIce ? 0.85 : isDeep ? 1.0 : drifting ? 0.84 : 0.62;
      const bermStrength = isIce ? 0.0 : isDeep ? 1.0 : drifting ? 0.86 : 0.56;

      if (!isSummer && this.wheelPrevValid[i]) {
        const segDist = Math.hypot(wx - this.wheelPrevX[i], wz - this.wheelPrevZ[i]);
        if (segDist < 6.0) {
          this.snowField.stampSegment(
            this.wheelPrevX[i],
            this.wheelPrevZ[i],
            wx,
            wz,
            rutHalfW,
            depth,
            bermStrength,
            isIce,
            this.wheelPhase[i]
          );
          this.wheelPhase[i] += segDist;
        }
      }

      this.wheelPrevX[i] = wx;
      this.wheelPrevZ[i] = wz;
      this.wheelPrevValid[i] = true;

      // Distant ground-hugging residual ribbon (strict per-wheel exact height + minimal 1.2cm lift)
      const ribbonIntensity = isSummer
        ? drifting ? 0.56 : 0.32
        : isDeep ? 0.92 : drifting ? 0.86 : isIce ? 0.48 : 0.66;
      const ribbonY = wq.height + 0.012;
      this.rutRibbons[i].addPoint(wx, ribbonY, wz, rutHalfW, ribbonIntensity, isIce, wq.slopeX, wq.slopeZ);
      this.rutRibbons[i].flush();
    }

    if (!isSummer) {
      this.snowField.flush();
    }
  }

  private updateParticles(dt: number): void {
    // 1. Advance global shader clock (animates sky clouds, snowfall & unfrozen river water waves!)
    this.snowTime += dt;
    if (this.track.waterMat) {
      this.track.waterMat.uniforms.uTime.value = this.snowTime;
    }
    if (this.snowFallPoints.visible) {
      this.snowFallMat.uniforms.uTime.value = this.snowTime;
      this.snowFallMat.uniforms.uCamPos.value.copy(this.camera.position);
      this.snowFallMat.uniforms.uIntensity.value = this.graphics.snowfallIntensity;
    }

    // 2. Tire spray particle update (upload buffer only when alive particles changed)
    let anyAlive = false;
    for (let i = 0; i < this.sprayCount; i++) {
      if (this.sprayLife[i] <= 0) continue;
      anyAlive = true;
      this.sprayLife[i] -= dt;
      if (this.sprayLife[i] <= 0) {
        this.sprayPos[i * 3 + 1] = -999;
        continue;
      }
      this.sprayVel[i * 3 + 1] -= 6.8 * dt;
      this.sprayPos[i * 3] += this.sprayVel[i * 3] * dt;
      this.sprayPos[i * 3 + 1] += this.sprayVel[i * 3 + 1] * dt;
      this.sprayPos[i * 3 + 2] += this.sprayVel[i * 3 + 2] * dt;
    }
    if (anyAlive || this.sprayDirty) {
      this.sprayDirty = false;
      (this.sprayGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // 3. Flying crash debris & metallic sparks
    let anyDebris = false;
    for (let i = 0; i < this.debrisCount; i++) {
      if (this.debrisLife[i] <= 0) continue;
      anyDebris = true;
      this.debrisLife[i] -= dt;
      if (this.debrisLife[i] <= 0) {
        this.debrisPos[i * 3 + 1] = -999;
        continue;
      }
      this.debrisVel[i * 3 + 1] -= 15.5 * dt;
      this.debrisPos[i * 3] += this.debrisVel[i * 3] * dt;
      this.debrisPos[i * 3 + 1] += this.debrisVel[i * 3 + 1] * dt;
      this.debrisPos[i * 3 + 2] += this.debrisVel[i * 3 + 2] * dt;
    }
    if (anyDebris || this.debrisDirty) {
      this.debrisDirty = false;
      (this.debrisGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.debrisGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    }

    // 4. Expanding 3D water ripple rings on the Vale Verde river
    for (let i = 0; i < this.splashRings.length; i++) {
      const r = this.splashRings[i];
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.mesh.visible = false;
        continue;
      }
      const prog = 1 - r.life / r.maxLife;
      const scale = 1.6 + prog * 7.8;
      r.mesh.scale.set(scale, 1, scale);
      r.mat.opacity = (1 - prog) * (1 - prog) * 0.62;
    }
  }

  private emitCrashDebris(
    hx: number,
    hy: number,
    hz: number,
    nx: number,
    nz: number,
    kind: string,
    impact: number
  ): void {
    const count = Math.min(24, Math.max(8, Math.round(10 + impact * 16)));
    for (let k = 0; k < count; k++) {
      const idx = this.debrisCursor;
      this.debrisCursor = (this.debrisCursor + 1) % this.debrisCount;

      this.debrisPos[idx * 3] = hx + (Math.random() - 0.5) * 0.55;
      this.debrisPos[idx * 3 + 1] = hy + Math.random() * 0.45;
      this.debrisPos[idx * 3 + 2] = hz + (Math.random() - 0.5) * 0.55;

      const spread = 3.5 + impact * 9.5;
      this.debrisVel[idx * 3] = nx * (2.5 + Math.random() * spread) + (Math.random() - 0.5) * 6.5;
      this.debrisVel[idx * 3 + 1] = 2.8 + Math.random() * (4.5 + impact * 5.2);
      this.debrisVel[idx * 3 + 2] = nz * (2.5 + Math.random() * spread) + (Math.random() - 0.5) * 6.5;
      this.debrisLife[idx] = 0.28 + Math.random() * 0.42;

      const isSpark = Math.random() < (kind === 'rock' ? 0.68 : 0.45);
      if (isSpark) {
        // Hot orange-gold metallic sparks
        this.debrisCol[idx * 3] = 1.0;
        this.debrisCol[idx * 3 + 1] = 0.62 + Math.random() * 0.3;
        this.debrisCol[idx * 3 + 2] = 0.14;
      } else if (kind === 'fence' || kind === 'cabin') {
        // Splintered warm timber chips
        this.debrisCol[idx * 3] = 0.58;
        this.debrisCol[idx * 3 + 1] = 0.39;
        this.debrisCol[idx * 3 + 2] = 0.22;
      } else if (kind === 'tree') {
        // Pine needles & bark chunks
        this.debrisCol[idx * 3] = this.track.isSummer ? 0.22 : 0.85;
        this.debrisCol[idx * 3 + 1] = this.track.isSummer ? 0.42 : 0.90;
        this.debrisCol[idx * 3 + 2] = this.track.isSummer ? 0.16 : 0.95;
      } else {
        // Granite dust/chip
        this.debrisCol[idx * 3] = 0.62;
        this.debrisCol[idx * 3 + 1] = 0.60;
        this.debrisCol[idx * 3 + 2] = 0.58;
      }
    }
    this.debrisDirty = true;
  }

  private spawnSplashRing(wx: number, wz: number, startScale: number, duration: number): void {
    const r = this.splashRings[this.splashRingCursor];
    this.splashRingCursor = (this.splashRingCursor + 1) % this.splashRings.length;
    r.life = duration;
    r.maxLife = duration;
    r.mesh.position.set(wx, this.track.lakeY + 0.06, wz);
    r.mesh.scale.set(startScale, 1, startScale);
    r.mat.opacity = 0.68;
    r.mesh.visible = true;
  }

  private updateCamera(dt: number, speed: number): void {
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);

    // Keep subtle velocity lead & hill sightline adaptation on dynamic chase cams
    const slopeLift = clamp(-this.wheelFwdSlope * 1.15, -0.45, 0.85);
    const velLeadScale = clamp(speed / 35, 0, 1) * 0.14;
    const leadX = this.carVel.x * velLeadScale;
    const leadZ = this.carVel.z * velLeadScale;

    if (this.mode === 'garage') {
      if (!this.garageDragging) {
        this.garageOrbitAngle += dt * 0.16;
      }
      const a = this.garageOrbitAngle;
      const dist = this.garageOrbitDist;
      _v3a.set(
        this.carPos.x + Math.sin(a) * Math.cos(this.garageOrbitPitch) * dist,
        this.carPos.y + 0.9 + Math.sin(this.garageOrbitPitch) * dist,
        this.carPos.z + Math.cos(a) * Math.cos(this.garageOrbitPitch) * dist
      );
      _v3b.set(this.carPos.x, this.carPos.y + 0.82, this.carPos.z);
      this.camPos.lerp(_v3a, 1 - Math.exp(-6 * dt));
      this.camLook.lerp(_v3b, 1 - Math.exp(-8 * dt));
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 46, 5, dt);
    } else if (this.mode === 'finished') {
      this.garageOrbitAngle += dt * 0.35;
      _v3a.set(
        this.carPos.x + Math.sin(this.garageOrbitAngle) * 9.5,
        this.carPos.y + 3.6,
        this.carPos.z + Math.cos(this.garageOrbitAngle) * 9.5
      );
      _v3b.set(this.carPos.x, this.carPos.y + 0.9, this.carPos.z);
      this.camPos.lerp(_v3a, 1 - Math.exp(-3.5 * dt));
      this.camLook.lerp(_v3b, 1 - Math.exp(-5 * dt));
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 52, 4, dt);
    } else if (this.idleCinemaActive) {
      // Automatic multi-angle cinematic showcase camera when parked idle!
      const shotDuration = 7.5;
      const total = this.idleCinemaTime;
      const shotIdx = Math.floor(total / shotDuration) % 4;
      const localT = (total % shotDuration) / shotDuration;
      let relAngle = 0;
      let dist = 7.0;
      let height = 1.6;
      let lookY = 0.85;
      let targetFov = 44;

      if (shotIdx === 0) {
        // Shot 1: Heroic low front 3/4 sweep showcasing headlights & mountains
        relAngle = -0.68 + localT * 1.15;
        dist = 6.4 - localT * 0.5;
        height = 1.25 + Math.sin(localT * Math.PI) * 0.35;
        lookY = 0.82;
        targetFov = 42;
      } else if (shotIdx === 1) {
        // Shot 2: Side profile glide showcasing livery, wheels & stance
        relAngle = 1.25 + localT * 0.75;
        dist = 6.9 + Math.sin(localT * Math.PI) * 0.6;
        height = 1.48;
        lookY = 0.88;
        targetFov = 40;
      } else if (shotIdx === 2) {
        // Shot 3: Dramatic low rear 3/4 angle showing wing & exhaust
        relAngle = Math.PI - 0.58 + localT * 1.16;
        dist = 5.9;
        height = 1.18 + localT * 0.45;
        lookY = 0.92;
        targetFov = 44;
      } else {
        // Shot 4: Elevated panoramic arctic orbit
        relAngle = total * 0.24;
        dist = 13.0 + Math.sin(localT * Math.PI) * 1.5;
        height = 5.0 + Math.sin(localT * Math.PI) * 1.0;
        lookY = 0.78;
        targetFov = 48;
      }

      const camAng = this.heading + relAngle;
      const cx = this.carPos.x + Math.sin(camAng) * dist;
      const cz = this.carPos.z + Math.cos(camAng) * dist;
      const groundAtCam = this.track.queryHeightFast(cx, cz).height;
      const cy = Math.max(this.carPos.y + height, groundAtCam + 0.95);

      _v3a.set(cx, cy, cz);
      _v3b.set(this.carPos.x, this.carPos.y + lookY, this.carPos.z);
      this.camPos.lerp(_v3a, 1 - Math.exp(-3.0 * dt));
      this.camLook.lerp(_v3b, 1 - Math.exp(-4.5 * dt));
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 2.8, dt);
    } else {
      // Racing / Countdown camera modes
      if (this.cameraMode === 'hood') {
        _v3a.set(this.carPos.x + sinH * 0.72, this.carPos.y + 1.38, this.carPos.z + cosH * 0.72);
        _v3b.set(this.carPos.x + sinH * 28, this.carPos.y + 1.15 + this.wheelFwdSlope * 18, this.carPos.z + cosH * 28);
        this.camPos.copy(_v3a);
        this.camLook.copy(_v3b);
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 64 + clamp(speed / 55, 0, 1) * 14, 6, dt);
      } else if (this.cameraMode === 'close') {
        _v3a.set(this.carPos.x - sinH * 5.6, this.carPos.y + 2.38 + slopeLift * 0.7, this.carPos.z - cosH * 5.6);
        _v3b.set(this.carPos.x + sinH * 8.5 + leadX, this.carPos.y + 1.05 + this.wheelFwdSlope * 2.2, this.carPos.z + cosH * 8.5 + leadZ);
        this.camPos.lerp(_v3a, 1 - Math.exp(-10 * dt));
        this.camLook.lerp(_v3b, 1 - Math.exp(-12 * dt));
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 58 + clamp(speed / 52, 0, 1) * 12, 6, dt);
      } else if (this.cameraMode === 'cinematic') {
        const sideSin = Math.sin(this.heading + 0.55);
        const sideCos = Math.cos(this.heading + 0.55);
        _v3a.set(this.carPos.x - sideSin * 9.8, this.carPos.y + 3.2, this.carPos.z - sideCos * 9.8);
        _v3b.set(this.carPos.x + sinH * 3.5 + leadX, this.carPos.y + 0.9, this.carPos.z + cosH * 3.5 + leadZ);
        this.camPos.lerp(_v3a, 1 - Math.exp(-4.8 * dt));
        this.camLook.lerp(_v3b, 1 - Math.exp(-7 * dt));
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 50 + clamp(speed / 56, 0, 1) * 10, 4, dt);
      } else {
        // Default smooth dynamic chase cam with drift velocity lead & hill sightline adaptation
        const backDist = 7.75 + clamp(speed / 55, 0, 1) * 1.45;
        _v3a.set(this.carPos.x - sinH * backDist, this.carPos.y + 3.15 + slopeLift, this.carPos.z - cosH * backDist);
        _v3b.set(this.carPos.x + sinH * 6.5 + leadX, this.carPos.y + 1.12 + this.wheelFwdSlope * 1.6, this.carPos.z + cosH * 6.5 + leadZ);
        this.camPos.lerp(_v3a, 1 - Math.exp(-8.5 * dt));
        this.camLook.lerp(_v3b, 1 - Math.exp(-12 * dt));
        const targetFov = 56 + clamp(speed / 52, 0, 1) * 12 + (this.boosting ? 5.5 : 0);
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 5.5, dt);
      }
    }

    // Screen shake on impacts / rough snow
    let sx = 0;
    let sy = 0;
    if (this.screenShake > 0.005) {
      sx = (Math.random() - 0.5) * this.screenShake * 0.55;
      sy = (Math.random() - 0.5) * this.screenShake * 0.4;
      this.screenShake = Math.max(0, this.screenShake - dt * 2.4);
    }

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camLook);

    // Subtle visceral horizon lean during high-speed cornering & drifts (level during idle cinema showcase)
    if (this.mode === 'racing' && !this.idleCinemaActive && (this.cameraMode === 'chase' || this.cameraMode === 'close')) {
      const targetLean = clamp(-this.yawRate * clamp(speed / 30, 0, 1) * 0.024, -0.036, 0.036);
      this.camLean = THREE.MathUtils.damp(this.camLean, targetLean, 7.5, dt);
      this.camera.rotateZ(this.camLean);
    } else {
      this.camLean = THREE.MathUtils.damp(this.camLean, 0, 6, dt);
    }
    this.camera.updateProjectionMatrix();

    // Keep sky dome centered, animate clouds & keep sun shadow frustum tightly following the car
    this.skyMesh.position.copy(this.camera.position);
    this.skyMat.uniforms.uTime.value = this.snowTime;
    this.sunLight.position.set(
      this.carPos.x + this.sunDir.x * 65,
      this.carPos.y + this.sunDir.y * 65 + 14,
      this.carPos.z + this.sunDir.z * 65
    );
    this.sunLight.target.position.copy(this.carPos);
  }

  private updatePostProcessing(speed: number): void {
    if (!this.postPass) return;
    const speedNorm = clamp(speed / 54, 0, 1);
    const u = this.postPass.uniforms;

    // 1. Speed-based motion blur
    if (this.graphics.motionBlur && this.mode === 'racing') {
      const targetBlur = Math.max(0, speedNorm - 0.25) * 1.15 * this.graphics.motionBlurIntensity + (this.boosting ? 0.35 : 0);
      u.uBlurStrength.value = THREE.MathUtils.lerp(u.uBlurStrength.value, targetBlur, 0.16);
      u.uChroma.value = THREE.MathUtils.lerp(u.uChroma.value, this.boosting ? 0.0085 : speedNorm * 0.0022, 0.15);
    } else {
      u.uBlurStrength.value = THREE.MathUtils.lerp(u.uBlurStrength.value, 0, 0.2);
      u.uChroma.value = 0;
    }

    // 2. Solar screen-space light scattering
    if (this.graphics.lightScattering) {
      _sunProj.copy(this.camera.position).addScaledVector(this.sunDir, 500);
      _sunProj.project(this.camera);
      const inFront = _sunProj.z < 1.0 && _sunProj.z > -1.0;
      const sx = _sunProj.x * 0.5 + 0.5;
      const sy = _sunProj.y * 0.5 + 0.5;
      const edgeFade = inFront
        ? clamp(1.25 - Math.hypot(sx - 0.5, sy - 0.5) * 0.9, 0, 1)
        : 0;
      u.uSunScreen.value.set(sx, sy);
      u.uSunVisible.value = THREE.MathUtils.lerp(u.uSunVisible.value, edgeFade, 0.15);
      u.uScatterStrength.value = this.graphics.timeOfDay === 'sunset' ? 1.05 : 0.78;
    } else {
      u.uScatterStrength.value = 0;
      u.uSunVisible.value = 0;
    }

    // 3. Subtle crimson-amber edge flash on hard collisions
    u.uImpactFlash.value = this.impactFlash;
  }

  private emitTelemetry(): void {
    const speed = Math.hypot(this.carVel.x, this.carVel.z);
    const kmh = Math.round(speed * 3.6);
    const fwdX = Math.sin(this.heading);
    const fwdZ = Math.cos(this.heading);
    const forwardVel = this.carVel.x * fwdX + this.carVel.z * fwdZ;
    const gear = forwardVel < -1.0 ? -1 : kmh < 22 ? 1 : kmh < 52 ? 2 : kmh < 84 ? 3 : kmh < 118 ? 4 : kmh < 156 ? 5 : 6;
    const gearMin = [0, 0, 20, 48, 80, 114, 152][Math.max(1, gear)];
    const gearMax = [1, 28, 58, 92, 128, 168, 225][Math.max(1, gear)];
    const rpm = clamp((kmh - gearMin) / Math.max(10, gearMax - gearMin), 0.12, 0.99);

    const nextCp = this.track.checkpoints[this.nextCheckpoint] ?? this.track.checkpoints[0];
    this.callbacks.onTelemetry({
      raceType: this.raceType,
      speedKmh: kmh,
      maxSpeedKmh: this.maxSpeedKmh,
      distanceKm: this.distanceM / 1000,
      rpm,
      gear,
      lap: this.lap,
      totalLaps: this.totalLaps,
      raceTimeMs: this.raceTimeMs,
      currentLapMs: this.raceTimeMs - this.lapStartMs,
      bestLapMs: this.bestLapMs,
      lastLapMs: this.lastLapMs,
      checkpoint: this.nextCheckpoint,
      totalCheckpoints: this.track.checkpoints.length,
      nextCheckpointX: nextCp ? nextCp.pos.x : 0,
      nextCheckpointZ: nextCp ? nextCp.pos.z : 0,
      driftScore: this.driftScore,
      activeDrift: Math.round(this.activeDrift),
      driftAngleDeg: this.driftAngleDeg,
      driftCombo: this.driftCombo,
      boostCharge: this.boostCharge,
      boosting: this.boosting,
      throttleInput: this.input.throttle,
      brakeInput: this.input.brake,
      handbrakeActive: this.input.handbrake,
      surface: this.currentSurface,
      offTrack: this.offTrack,
      countdownValue: Math.max(0, Math.ceil(this.countdownTimer)),
      goFlash: this.goFlashTimer > 0,
      checkpointFlash: this.checkpointFlashTimer > 0,
      lapFlash: this.lapFlashTimer > 0,
      turnHint: this.turnHint,
      turnDistanceM: this.turnDistanceM,
      wrongWay: this.wrongWay,
      progress: this.lastSampleProgress,
      carX: this.carPos.x,
      carZ: this.carPos.z,
      carHeading: this.heading,
      cameraMode: this.cameraMode,
      idleCinemaActive: this.idleCinemaActive,
      minimapPoints: this.track.minimapPoints,
      lakeInfo: this.track.lakeInfo,
      cabinPoints: this.track.cabinPoints,
      isSummer: this.track.isSummer,
      newRecord: this.newRecord,
    });
  }

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      // Pace software WebGL cleanly with fenceSync + 80ms rest (Three.js skill §2.3)
      const gl = this.renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(this.loop, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = requestAnimationFrame(this.loop);
    }
  }

  private loop = (): void => {
    if (this.disposed) return;
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.mergeInputs();

    if (this.mode === 'countdown') {
      this.countdownTimer -= dt;
      const cInt = Math.ceil(this.countdownTimer);
      if (cInt !== this.lastCountdownInt && cInt >= 1 && cInt <= 3) {
        this.lastCountdownInt = cInt;
        this.audio.playCountdownBeep(false);
        if (this.controls.haptics) navigator.vibrate?.(14);
      }
      if (this.countdownTimer <= 0) {
        this.lastCountdownInt = 0;
        this.goFlashTimer = 0.9;
        this.audio.playCountdownBeep(true);
        if (this.controls.haptics) navigator.vibrate?.([28, 18, 28]);
        this.setMode('racing');
      }
      this.audio.update(0.28 + this.input.throttle * 0.55, 0, 0, 1, this.input.throttle, false, true);
      this.car.setBrakeLight(true);
      this.car.setExhaustFlame(this.input.throttle > 0.5 ? 0.55 : 0);
    } else if (this.mode === 'racing') {
      this.stepPhysics(dt);
    } else if (this.mode === 'paused') {
      this.audio.update(0.1, 0, 0, 1, 0, false, false);
    }

    const speed = Math.hypot(this.carVel.x, this.carVel.z);
    if (this.mode !== 'paused') {
      this.updateParticles(dt);
      if (this.mode === 'racing' && !this.track.isSummer) {
        this.snowField.tickSnowRefill(dt, this.graphics.snowfallIntensity);
        this.snowField.flush();
      }
      if (this.track.isSummer) {
        this.wakeField.step(dt);
      }
    }
    this.updateCamera(dt, speed);
    this.updatePostProcessing(speed);

    // Render frame
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    // Throttle telemetry updates to React UI (10 Hz mobile / 15 Hz desktop) for smoother frame pacing
    this.hudEmitAccum += dt;
    const emitInterval = this.isMobileGpu ? 0.10 : 0.066;
    if (this.hudEmitAccum >= emitInterval) {
      this.hudEmitAccum = 0;
      this.emitTelemetry();
    }

    this.scheduleNextFrame();
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.unbindEvents();
    this.audio.dispose();
    this.track.dispose();
    this.car.dispose();
    this.snowFallGeo.dispose();
    this.snowFallMat.dispose();
    this.sprayGeo.dispose();
    (this.sprayPoints.material as THREE.Material).dispose();
    this.debrisGeo.dispose();
    this.debrisMat.dispose();
    this.splashRingGeo.dispose();
    this.splashRings.forEach((r) => r.mat.dispose());
    this.snowField.dispose();
    this.wakeField.dispose();
    this.bermGeo.dispose();
    this.bermMat.dispose();
    this.rutRibbons.forEach((r) => r.dispose());
    this.rutTextures.map.dispose();
    this.rutTextures.normalMap.dispose();
    this.rutTextures.roughnessMap.dispose();
    this.rutMat.dispose();
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    if (this.envRT) this.envRT.dispose();
    this.pmrem.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
