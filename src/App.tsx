/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, SlidersHorizontal, Trophy, Wrench } from 'lucide-react';
import { RallyEngine } from './game/engine';
import { GarageOverlay } from './components/GarageOverlay';
import { RaceHud } from './components/RaceHud';
import { GraphicsPanel } from './components/GraphicsPanel';
import {
  DEFAULT_CAR_CONFIG,
  DEFAULT_CONTROLS,
  DEFAULT_GRAPHICS,
  STAGES,
  type BestRecords,
  type CarConfig,
  type ControlSettings,
  type GameMode,
  type GraphicsSettings,
  type RaceType,
  type StageId,
  type TelemetryData,
} from './game/types';

const STORAGE_CAR = 'nordkapp_car_v1';
const STORAGE_GFX = 'nordkapp_gfx_v1';
const STORAGE_CTRL = 'nordkapp_ctrl_v1';
const STORAGE_REC = 'nordkapp_rec_v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

function formatMs(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '--:--.--';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const hundredths = Math.floor((ms % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

const INITIAL_TELEMETRY: TelemetryData = {
  raceType: 'rally',
  speedKmh: 0,
  maxSpeedKmh: 0,
  distanceKm: 0,
  rpm: 0.12,
  gear: 1,
  lap: 1,
  totalLaps: 3,
  raceTimeMs: 0,
  currentLapMs: 0,
  bestLapMs: null,
  lastLapMs: null,
  checkpoint: 0,
  totalCheckpoints: 5,
  nextCheckpointX: 0,
  nextCheckpointZ: 0,
  driftScore: 0,
  activeDrift: 0,
  driftAngleDeg: 0,
  driftCombo: 1,
  boostCharge: 0.65,
  boosting: false,
  throttleInput: 0,
  brakeInput: 0,
  handbrakeActive: false,
  surface: 'packed',
  offTrack: false,
  countdownValue: 0,
  goFlash: false,
  checkpointFlash: false,
  lapFlash: false,
  turnHint: 'none',
  turnDistanceM: 0,
  wrongWay: false,
  progress: 0,
  carX: 0,
  carZ: 0,
  carHeading: 0,
  cameraMode: 'chase',
  idleCinemaActive: false,
  minimapPoints: [],
  lakeInfo: { x: 0, z: 0, rx: 1, rz: 1 },
  cabinPoints: [],
  newRecord: false,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RallyEngine | null>(null);

  const [carConfig, setCarConfig] = useState<CarConfig>(() => loadJson(STORAGE_CAR, DEFAULT_CAR_CONFIG));
  const [graphics, setGraphics] = useState<GraphicsSettings>(() => loadJson(STORAGE_GFX, DEFAULT_GRAPHICS));
  const [controls, setControls] = useState<ControlSettings>(() => loadJson(STORAGE_CTRL, DEFAULT_CONTROLS));
  const [records, setRecords] = useState<BestRecords>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_REC);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const [stageId, setStageId] = useState<StageId>('tromso_fjord');
  const [raceType, setRaceType] = useState<RaceType>('rally');
  const [mode, setMode] = useState<GameMode>('garage');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryData>(INITIAL_TELEMETRY);

  const stageRef = useRef(stageId);
  stageRef.current = stageId;

  // Mount Three.js RallyEngine once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    try {
      const engine = new RallyEngine(container, carConfig, graphics, controls, stageId, {
        onTelemetry: (data) => setTelemetry(data),
        onModeChange: (nextMode) => {
          setMode(nextMode);
        },
        onWebglError: (msg) => setWebglError(msg),
      });
      engineRef.current = engine;
    } catch (err) {
      setWebglError('Não foi possível inicializar o renderizador 3D WebGL neste dispositivo.');
    }

    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save best records on finish
  useEffect(() => {
    if (mode !== 'finished') return;
    setRecords((prev) => {
      const key = stageRef.current;
      const cur = prev[key] ?? {};
      const nextBestLap =
        telemetry.bestLapMs && (!cur.bestLapMs || telemetry.bestLapMs < cur.bestLapMs)
          ? telemetry.bestLapMs
          : cur.bestLapMs;
      const nextBestDrift =
        telemetry.driftScore > (cur.bestDrift ?? 0) ? telemetry.driftScore : cur.bestDrift;
      const next: BestRecords = {
        ...prev,
        [key]: {
          ...cur,
          bestLapMs: nextBestLap,
          bestDrift: nextBestDrift,
        },
      };
      try {
        localStorage.setItem(STORAGE_REC, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, [mode, telemetry.bestLapMs, telemetry.driftScore]);

  // DeviceOrientation tilt steering for Android & iOS
  useEffect(() => {
    if (controls.steeringMode !== 'tilt') return;
    const onOrient = (e: DeviceOrientationEvent) => {
      const isLandscape = window.innerWidth > window.innerHeight;
      const raw = isLandscape ? e.beta ?? 0 : e.gamma ?? 0;
      // Deadzone & clamp to ±28 deg
      const clamped = Math.max(-28, Math.min(28, raw));
      const norm = Math.abs(clamped) < 2.2 ? 0 : clamped / 28;
      // Invert so tilting left steers left (+1 in engine)
      engineRef.current?.setTiltSteer(-norm);
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [controls.steeringMode]);

  const requestTiltPermission = useCallback(() => {
    const dev = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof dev?.requestPermission === 'function') {
      dev.requestPermission().catch(() => {});
    }
  }, []);

  const handleCarChange = useCallback((next: CarConfig) => {
    setCarConfig(next);
    engineRef.current?.updateCarConfig(next);
    try {
      localStorage.setItem(STORAGE_CAR, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const handleGraphicsChange = useCallback((next: GraphicsSettings) => {
    setGraphics(next);
    engineRef.current?.updateGraphics(next);
    try {
      localStorage.setItem(STORAGE_GFX, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const handleControlsChange = useCallback((next: ControlSettings) => {
    setControls(next);
    engineRef.current?.updateControls(next);
    try {
      localStorage.setItem(STORAGE_CTRL, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const handleStageChange = useCallback((nextStage: StageId) => {
    setStageId(nextStage);
    engineRef.current?.rebuildTrack(nextStage);
  }, []);

  const handleStartRace = useCallback(
    (type: RaceType) => {
      setRaceType(type);
      const storedBest = records[stageId]?.bestLapMs ?? null;
      engineRef.current?.startRace(type, storedBest);
    },
    [records, stageId]
  );

  const handleTouchInput = useCallback(
    (input: { steer?: number; throttle?: number; brake?: number; handbrake?: boolean; boost?: boolean }) => {
      engineRef.current?.setTouchInput(input);
    },
    []
  );

  const activeStage = STAGES.find((s) => s.id === stageId) ?? STAGES[0];

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0b1320]">
      {/* Dedicated isolated WebGL canvas container */}
      <div ref={mountRef} className="fixed inset-0 z-0" />

      {webglError && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0b1320] p-6 text-center">
          <h1 className="font-display text-2xl font-bold text-white">Nordkapp Rally 3D</h1>
          <p className="mt-2 max-w-md text-sm text-slate-300">{webglError}</p>
        </div>
      )}

      {!webglError && mode === 'garage' && (
        <GarageOverlay
          carConfig={carConfig}
          stageId={stageId}
          records={records}
          muted={controls.muted}
          onCarChange={handleCarChange}
          onStageChange={handleStageChange}
          onStartRace={handleStartRace}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggleMute={() => handleControlsChange({ ...controls, muted: !controls.muted })}
        />
      )}

      {!webglError && (mode === 'countdown' || mode === 'racing') && (
        <RaceHud
          telemetry={telemetry}
          controls={controls}
          onTouchInput={handleTouchInput}
          onPause={() => engineRef.current?.togglePause()}
          onCycleCamera={() => engineRef.current?.cycleCamera()}
          onResetCar={() => engineRef.current?.resetCarToTrack()}
          onToggleMute={() => handleControlsChange({ ...controls, muted: !controls.muted })}
        />
      )}

      {/* PAUSE OVERLAY */}
      {!webglError && mode === 'paused' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-xs rounded-xl border border-white/15 bg-[#0b1320] p-5 text-white shadow-2xl">
            <h2 className="font-display text-xl font-bold">
              {raceType === 'free_roam' ? 'Mundo Livre Pausado' : 'Corrida Pausada'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {activeStage.name}
              {raceType === 'free_roam'
                ? ` · ${telemetry.distanceKm.toFixed(2)} km explorados`
                : ` · Volta ${telemetry.lap}/${telemetry.totalLaps}`}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => engineRef.current?.togglePause()}
                className="flex h-11 items-center justify-center gap-2 rounded-lg bg-amber-500 text-sm font-bold text-[#0b1320] hover:bg-amber-400 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>Continuar</span>
              </button>
              <button
                type="button"
                onClick={() => handleStartRace(raceType)}
                className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white hover:bg-white/15 cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Reiniciar</span>
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white hover:bg-white/15 cursor-pointer"
              >
                <SlidersHorizontal className="h-4 w-4" />
                <span>Gráficos e Controles</span>
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.returnToGarage()}
                className="flex h-11 items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-slate-200 hover:bg-white/15 cursor-pointer"
              >
                <Wrench className="h-4 w-4" />
                <span>Voltar à Garagem</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FINISH / RESULTS OVERLAY */}
      {!webglError && mode === 'finished' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-sm rounded-xl border border-white/15 bg-[#0b1320]/94 p-6 text-white shadow-2xl">
            <div className="flex items-center gap-2.5">
              <Trophy className="h-6 w-6 text-amber-400" />
              <div>
                <h2 className="font-display text-2xl font-bold leading-none">Etapa Concluída</h2>
                <p className="mt-1 text-xs text-slate-300">
                  {activeStage.name}
                  {telemetry.newRecord && ' · Novo Recorde'}
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3 border-y border-white/10 py-4 tabular-nums">
              <div>
                <div className="text-[11px] text-slate-400">Tempo Total</div>
                <div className="font-display text-lg font-bold text-white">{formatMs(telemetry.raceTimeMs)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Melhor Volta</div>
                <div className="font-display text-lg font-bold text-amber-400">{formatMs(telemetry.bestLapMs)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Pontos de Drift</div>
                <div className="font-display text-lg font-bold text-white">{telemetry.driftScore}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Recorde da Pista</div>
                <div className="font-display text-lg font-bold text-slate-200">
                  {formatMs(records[stageId]?.bestLapMs)}
                </div>
              </div>
            </div>

            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => engineRef.current?.returnToGarage()}
                className="flex h-11 flex-1 items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white hover:bg-white/15 cursor-pointer"
              >
                <Wrench className="h-4 w-4" />
                <span>Garagem</span>
              </button>
              <button
                type="button"
                onClick={() => handleStartRace(raceType)}
                className="flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-amber-500 text-sm font-bold text-[#0b1320] hover:bg-amber-400 cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Correr Novamente</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GRAPHICS & MOBILE CONTROLS MODAL */}
      <GraphicsPanel
        open={settingsOpen}
        graphics={graphics}
        controls={controls}
        onClose={() => setSettingsOpen(false)}
        onGraphicsChange={handleGraphicsChange}
        onControlsChange={handleControlsChange}
        onRequestTiltPermission={requestTiltPermission}
      />
    </div>
  );
}
