export type GameMode = 'garage' | 'countdown' | 'racing' | 'paused' | 'finished';

export type CarModelId = 'nordico_rs4' | 'alpen_gtr' | 'tundra_xraid';
export type PaintFinish = 'metallic' | 'matte' | 'pearl';
export type LiveryPattern = 'clean' | 'stripes' | 'chevron' | 'duotone';
export type SpoilerStyle = 'none' | 'lip' | 'wrc' | 'gt_dual';
export type WheelStyle = 'multispoke' | 'turbofan' | 'five_spoke' | 'beadlock';
export type HeadlightColor = 'xenon' | 'rally_yellow';
export type TireCompound = 'ice_spikes' | 'snow_soft' | 'mixed';
export type SuspensionPreset = 'low' | 'rally' | 'high';
export type EngineTune = 'stock' | 'stage1' | 'stage2';

export type StageId = 'tromso_fjord' | 'glacier_pass' | 'summer_valley';
export type RaceType = 'rally' | 'time_trial' | 'free_roam';
export type TimeOfDay = 'dawn' | 'noon' | 'sunset';
export type ColorGradePreset = 'cinematic' | 'arctic_cold' | 'nordic_gold';
export type SteeringMode = 'buttons' | 'wheel' | 'tilt';
export type CameraMode = 'chase' | 'close' | 'hood' | 'cinematic';

export interface CarConfig {
  model: CarModelId;
  color: string;
  accentColor: string;
  finish: PaintFinish;
  livery: LiveryPattern;
  spoiler: SpoilerStyle;
  wheelStyle: WheelStyle;
  wheelColor: string;
  roofLightBar: boolean;
  mudflaps: boolean;
  mudflapColor: string;
  headlightColor: HeadlightColor;
  tires: TireCompound;
  suspension: SuspensionPreset;
  engineTune: EngineTune;
  raceNumber: number;
}

export interface GraphicsSettings {
  timeOfDay: TimeOfDay;
  softShadows: boolean;
  planarReflections: boolean;
  lightScattering: boolean;
  motionBlur: boolean;
  motionBlurIntensity: number; // 0..1
  colorGrading: ColorGradePreset;
  particles: boolean;
  snowfallIntensity: number; // 0..1
  exposure: number; // 0.8..1.35
}

export interface ControlSettings {
  steeringMode: SteeringMode;
  steeringSensitivity: number; // 0.6..1.6
  autoGas: boolean;
  haptics: boolean;
  muted: boolean;
}

export type TurnHint = 'none' | 'left' | 'right' | 'sharp_left' | 'sharp_right';

export interface TelemetryData {
  raceType: RaceType;
  speedKmh: number;
  maxSpeedKmh: number;
  distanceKm: number;
  rpm: number; // 0..1
  gear: number; // -1 = R, 0 = N, 1..6
  lap: number;
  totalLaps: number;
  raceTimeMs: number;
  currentLapMs: number;
  bestLapMs: number | null;
  lastLapMs: number | null;
  checkpoint: number;
  totalCheckpoints: number;
  nextCheckpointX: number;
  nextCheckpointZ: number;
  driftScore: number;
  activeDrift: number;
  driftAngleDeg: number;
  driftCombo: number;
  boostCharge: number; // 0..1
  boosting: boolean;
  throttleInput: number; // 0..1
  brakeInput: number; // 0..1
  handbrakeActive: boolean;
  surface: 'packed' | 'ice' | 'deep_snow' | 'water';
  offTrack: boolean;
  countdownValue: number; // 3, 2, 1, 0 (GO)
  goFlash: boolean;
  checkpointFlash: boolean;
  lapFlash: boolean;
  turnHint: TurnHint;
  turnDistanceM: number;
  wrongWay: boolean;
  progress: number; // 0..1 around lap
  carX: number;
  carZ: number;
  carHeading: number;
  cameraMode: CameraMode;
  idleCinemaActive: boolean;
  minimapPoints: Array<{ x: number; z: number }>;
  lakeInfo: { x: number; z: number; rx: number; rz: number };
  cabinPoints: Array<{ x: number; z: number }>;
  isSummer?: boolean;
  newRecord: boolean;
}

export interface BestRecords {
  [stageKey: string]: {
    bestLapMs?: number;
    bestRaceMs?: number;
    bestDrift?: number;
  };
}

export interface InputState {
  steer: number; // -1 (left) to +1 (right)
  throttle: number; // 0..1
  brake: number; // 0..1
  handbrake: boolean;
  boost: boolean;
}

export const PAINT_COLORS = [
  { id: 'alpine_red', label: 'Vermelho Alpino', hex: '#c8282b', accent: '#f8fafc' },
  { id: 'cobalt_blue', label: 'Azul Cobalto', hex: '#1e50a2', accent: '#f59e0b' },
  { id: 'snow_white', label: 'Branco Neve', hex: '#e8edf2', accent: '#dc2626' },
  { id: 'solstice_yellow', label: 'Amarelo Solstício', hex: '#eab308', accent: '#111827' },
  { id: 'pine_green', label: 'Verde Pinheiro', hex: '#1b5e43', accent: '#e5e7eb' },
  { id: 'obsidian', label: 'Grafite Obsidiana', hex: '#262b33', accent: '#ef4444' },
  { id: 'arctic_orange', label: 'Laranja Ártico', hex: '#ea580c', accent: '#f8fafc' },
  { id: 'titanium', label: 'Prata Titânio', hex: '#8e98a4', accent: '#0284c7' },
] as const;

export const WHEEL_COLORS = [
  { id: 'gold', label: 'Ouro Rally', hex: '#c9a24b' },
  { id: 'white', label: 'Branco', hex: '#e5e7eb' },
  { id: 'graphite', label: 'Grafite', hex: '#374151' },
  { id: 'bronze', label: 'Bronze', hex: '#8b5e3c' },
] as const;

export const CAR_MODELS: Array<{
  id: CarModelId;
  name: string;
  tagline: string;
  powerHp: number;
  weightKg: number;
  gripRating: number;
}> = [
  {
    id: 'nordico_rs4',
    name: 'Nórdico RS-4',
    tagline: 'Hatch WRC · Tração Integral Ágil',
    powerHp: 380,
    weightKg: 1190,
    gripRating: 92,
  },
  {
    id: 'alpen_gtr',
    name: 'Alpen GT-R',
    tagline: 'Cupê Turbo · Alta Velocidade',
    powerHp: 445,
    weightKg: 1245,
    gripRating: 86,
  },
  {
    id: 'tundra_xraid',
    name: 'Tundra X-Raid',
    tagline: 'Crossover Raid · Estabilidade Total',
    powerHp: 410,
    weightKg: 1380,
    gripRating: 96,
  },
];

export const STAGES: Array<{
  id: StageId;
  name: string;
  region: string;
  lengthLabel: string;
  surfaceLabel: string;
  difficulty: string;
}> = [
  {
    id: 'tromso_fjord',
    name: 'Fiorde de Tromsø',
    region: 'Noruega Ártica',
    lengthLabel: '1,3 km',
    surfaceLabel: 'Neve compactada e lago congelado',
    difficulty: 'Rápida',
  },
  {
    id: 'glacier_pass',
    name: 'Passo do Glaciar',
    region: 'Alpes Escandinavos',
    lengthLabel: '1,5 km',
    surfaceLabel: 'Curvas técnicas e gelo negro',
    difficulty: 'Técnica',
  },
  {
    id: 'summer_valley',
    name: 'Vale Verde',
    region: 'Fiorde de Verão',
    lengthLabel: '1,4 km',
    surfaceLabel: 'Terra batida, grama e rio cristalino',
    difficulty: 'Rápida',
  },
];

export const DEFAULT_CAR_CONFIG: CarConfig = {
  model: 'nordico_rs4',
  color: '#1e50a2',
  accentColor: '#f59e0b',
  finish: 'metallic',
  livery: 'stripes',
  spoiler: 'wrc',
  wheelStyle: 'multispoke',
  wheelColor: '#c9a24b',
  roofLightBar: true,
  mudflaps: true,
  mudflapColor: '#c8282b',
  headlightColor: 'rally_yellow',
  tires: 'ice_spikes',
  suspension: 'rally',
  engineTune: 'stage1',
  raceNumber: 42,
};

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  timeOfDay: 'dawn',
  softShadows: true,
  planarReflections: true,
  lightScattering: true,
  motionBlur: true,
  motionBlurIntensity: 0.65,
  colorGrading: 'cinematic',
  particles: true,
  snowfallIntensity: 0.65,
  exposure: 1.05,
};

export const DEFAULT_CONTROLS: ControlSettings = {
  steeringMode: 'buttons',
  steeringSensitivity: 1.0,
  autoGas: false,
  haptics: true,
  muted: false,
};
