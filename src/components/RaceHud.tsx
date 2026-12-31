import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Flame,
  Gauge,
  Mountain,
  Pause,
  RotateCcw,
  Route,
  Snowflake,
  Trophy,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import type { ControlSettings, TelemetryData, TurnHint } from '../game/types';

interface RaceHudProps {
  telemetry: TelemetryData;
  controls: ControlSettings;
  onTouchInput: (input: {
    steer?: number;
    throttle?: number;
    brake?: number;
    handbrake?: boolean;
    boost?: boolean;
  }) => void;
  onPause: () => void;
  onCycleCamera: () => void;
  onResetCar: () => void;
  onToggleMute: () => void;
}

function formatTime(ms: number): string {
  const totalSec = Math.max(0, ms) / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const hundredths = Math.floor((Math.max(0, ms) % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function getCardinalLabel(headingRad: number): { label: string; deg: number } {
  // Convert heading (+Z forward, CCW left) to compass degrees (0 = N, 90 = L, 180 = S, 270 = O)
  const raw = ((-headingRad * 180) / Math.PI + 360) % 360;
  const dirs = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
  const idx = Math.round(raw / 45) % 8;
  return { label: dirs[idx], deg: Math.round(raw) };
}

const SURFACE_INFO: Record<
  TelemetryData['surface'],
  { label: string; colorClass: string; Icon: React.FC<{ className?: string }> }
> = {
  packed: { label: 'Neve', colorClass: 'text-sky-200', Icon: Snowflake },
  ice: { label: 'Gelo', colorClass: 'text-cyan-300', Icon: Waves },
  deep_snow: { label: 'Neve fofa', colorClass: 'text-amber-200', Icon: Mountain },
  water: { label: 'Água', colorClass: 'text-cyan-300', Icon: Waves },
};

const CAMERA_LABELS: Record<TelemetryData['cameraMode'], string> = {
  chase: 'Ext',
  close: 'Próx',
  hood: 'Capô',
  cinematic: 'Cine',
};

/* --- Precision-Engineered Custom Rally Hardware SVG Icons --- */

/** Symmetrical wide automotive brake pedal with anti-slip tread grooves */
const BrakePedalIcon: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 40 36" className="h-8 w-9 sm:h-9 sm:w-10" aria-hidden="true">
    {/* Centered pedal arm */}
    <rect x="17" y="1" width="6" height="9" rx="1.5" fill="currentColor" opacity={active ? 0.9 : 0.45} />
    {/* Wide rounded brake pad */}
    <rect
      x="4"
      y="8.5"
      width="32"
      height="24"
      rx="4.5"
      fill={active ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.06)'}
      stroke="currentColor"
      strokeWidth="2.4"
    />
    {/* Three centered rubber grip grooves */}
    <rect x="10" y="13.5" width="20" height="2.6" rx="1.3" fill="currentColor" />
    <rect x="10" y="19.2" width="20" height="2.6" rx="1.3" fill="currentColor" />
    <rect x="10" y="24.9" width="20" height="2.6" rx="1.3" fill="currentColor" />
  </svg>
);

/** Symmetrical tall machined-aluminum accelerator pedal */
const GasPedalIcon: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 48" className="h-11 w-9 sm:h-12 sm:w-10" aria-hidden="true">
    {/* Centered linkage stalk */}
    <rect x="15" y="1.5" width="6" height="8" rx="1.5" fill="currentColor" opacity={active ? 0.9 : 0.45} />
    {/* Tapered racing throttle pedal */}
    <path
      d="M11 8 H25 Q28.2 8 27.8 11.4 L26.2 41.2 Q26 44.5 22.8 44.5 H13.2 Q10 44.5 9.8 41.2 L8.2 11.4 Q7.8 8 11 8 Z"
      fill={active ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.06)'}
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinejoin="round"
    />
    {/* Tapered machined grip slots */}
    <rect x="12.5" y="14" width="11" height="2.8" rx="1.4" fill="currentColor" />
    <rect x="13" y="21" width="10" height="2.8" rx="1.4" fill="currentColor" />
    <rect x="13.5" y="28" width="9" height="2.8" rx="1.4" fill="currentColor" />
    <rect x="14" y="35" width="8" height="2.8" rx="1.4" fill="currentColor" />
  </svg>
);

/** Crisp hydraulic rally handbrake lever (rotates upward when engaged) */
const HandbrakeIcon: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 36" className="h-6 w-6 sm:h-7 sm:w-7" aria-hidden="true">
    {/* Base mounting rail */}
    <rect x="5" y="27.5" width="26" height="4" rx="2" fill="currentColor" opacity="0.6" />
    {/* Pivot bolt */}
    <circle cx="11.5" cy="25" r="3.4" fill="currentColor" />
    {/* Angled lever & ergonomic handle */}
    <g
      style={{
        transformOrigin: '11.5px 25px',
        transform: active ? 'rotate(-20deg)' : 'rotate(0deg)',
        transition: 'transform 85ms ease-out',
      }}
    >
      <line x1="11.5" y1="25" x2="26" y2="9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <line x1="21.5" y1="14" x2="28" y2="6.8" stroke="currentColor" strokeWidth="5.4" strokeLinecap="round" />
    </g>
    {/* Subtle motion arc */}
    <path d="M6.5 18.5 A9.5 9.5 0 0 1 11 11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.72" />
  </svg>
);

/** Mathematically exact tangent turbocharger scroll with centered 6-blade impeller */
const TurboIcon: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 36 36" className="h-6 w-6" aria-hidden="true">
    {/* Exact circle-to-pipe snail housing: center (17, 19), r=9, pipe tangent at y=10 and x=25.29, y=15.5 */}
    <path
      d="M 17 10 H 30 V 15.5 H 25.29 A 9 9 0 1 1 17 10 Z"
      fill={active ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.06)'}
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinejoin="round"
    />
    {/* Symmetrical 6-blade compressor wheel strictly centered on (17, 19) */}
    <g transform="translate(17 19)">
      {[0, 60, 120, 180, 240, 300].map((deg) => (
        <line
          key={deg}
          x1="0"
          y1="-2.2"
          x2="1.4"
          y2="-6.1"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          transform={`rotate(${deg})`}
        />
      ))}
      <circle cx="0" cy="0" r="2.2" fill="currentColor" />
    </g>
  </svg>
);

/** WRC Co-Driver Pace-Note Turn Warning */
const PaceNoteBanner: React.FC<{ hint: TurnHint; distanceM: number }> = ({ hint, distanceM }) => {
  if (hint === 'none') return null;
  const isSharp = hint === 'sharp_left' || hint === 'sharp_right';
  const isLeft = hint === 'left' || hint === 'sharp_left';
  return (
    <div
      className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 shadow-lg ${
        isSharp
          ? 'border-red-300/70 bg-red-600/90 text-white'
          : 'border-amber-300/70 bg-[#0b1320]/88 text-amber-300'
      }`}
    >
      {isLeft ? (
        <CornerUpLeft className={isSharp ? 'h-5 w-5 stroke-[2.8]' : 'h-5 w-5 stroke-[2.4]'} />
      ) : (
        <CornerUpRight className={isSharp ? 'h-5 w-5 stroke-[2.8]' : 'h-5 w-5 stroke-[2.4]'} />
      )}
      <div className="flex items-baseline gap-1.5 leading-none">
        <span className="font-display text-sm font-bold tracking-wide">
          {isSharp ? (isLeft ? 'FECHADA ESQ' : 'FECHADA DIR') : isLeft ? 'ESQUERDA' : 'DIREITA'}
        </span>
        <span className="text-[11px] font-semibold opacity-90 tabular-nums">{distanceM}m</span>
      </div>
    </div>
  );
};

export const RaceHud: React.FC<RaceHudProps> = ({
  telemetry,
  controls,
  onTouchInput,
  onPause,
  onCycleCamera,
  onResetCar,
  onToggleMute,
}) => {
  const isFreeRoam = telemetry.raceType === 'free_roam';

  // Interactive virtual steering wheel state
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const wheelPointerId = useRef<number | null>(null);
  const [wheelAngle, setWheelAngle] = useState(0);

  // Smooth progressive arrow steering state for buttons mode
  const steerLeftHeld = useRef(false);
  const steerRightHeld = useRef(false);
  const steerCurrent = useRef(0);
  const [leftActive, setLeftActive] = useState(false);
  const [rightActive, setRightActive] = useState(false);
  const [gasActive, setGasActive] = useState(false);
  const [brakeActive, setBrakeActive] = useState(false);
  const [handbrakeActive, setHandbrakeActive] = useState(false);
  const [boostActive, setBoostActive] = useState(false);

  // Progressive steering ramp for crisp mobile arrow control
  useEffect(() => {
    if (controls.steeringMode !== 'buttons') return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const target = steerLeftHeld.current ? 1 : steerRightHeld.current ? -1 : 0;
      const rate = target === 0 ? 11.5 : 7.0;
      steerCurrent.current += (target - steerCurrent.current) * (1 - Math.exp(-rate * dt));
      if (Math.abs(steerCurrent.current) < 0.01 && target === 0) steerCurrent.current = 0;
      onTouchInput({ steer: steerCurrent.current });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [controls.steeringMode, onTouchInput]);

  const handleWheelMove = useCallback(
    (clientX: number) => {
      const el = wheelRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const norm = Math.max(-1, Math.min(1, (clientX - cx) / (rect.width * 0.52)));
      setWheelAngle(norm * 88);
      onTouchInput({ steer: -norm });
    },
    [onTouchInput]
  );

  // Cache SVG minimap geometry including frozen lake oval & cabin landmarks
  const minimapBounds = useMemo(() => {
    const pts = telemetry.minimapPoints;
    if (pts.length < 3) return null;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    // Expand minimap bounds in Open World so distant cabins & lake stay inside
    const pad = isFreeRoam ? 78 : 28;
    const span = Math.max(maxX - minX, maxZ - minZ, 1) + pad * 2;
    const offsetX = (span - (maxX - minX + pad * 2)) * 0.5;
    const offsetZ = (span - (maxZ - minZ + pad * 2)) * 0.5;
    const mapX = (x: number) => ((x - minX + pad + offsetX) / span) * 100;
    const mapZ = (z: number) => ((z - minZ + pad + offsetZ) / span) * 100;
    const scaleR = (r: number) => (r / span) * 100;
    const d =
      pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${mapX(p.x).toFixed(1)},${mapZ(p.z).toFixed(1)}`)
        .join(' ') + ' Z';
    return {
      d,
      startX: mapX(pts[0].x),
      startZ: mapZ(pts[0].z),
      mapX,
      mapZ,
      scaleR,
    };
  }, [telemetry.minimapPoints, isFreeRoam]);

  // Derived visual states (combines touch + keyboard inputs from engine)
  const visualGas = gasActive || telemetry.throttleInput > 0.25;
  const visualBrake = brakeActive || telemetry.brakeInput > 0.2;
  const visualHandbrake = handbrakeActive || telemetry.handbrakeActive;
  const visualBoost = boostActive || telemetry.boosting;
  const isRedline = telemetry.rpm > 0.87;
  const baseSurfaceMeta = SURFACE_INFO[telemetry.surface];
  const surfaceMeta = telemetry.isSummer
    ? telemetry.surface === 'packed'
      ? { label: 'Terra', colorClass: 'text-amber-200', Icon: Route }
      : telemetry.surface === 'deep_snow'
        ? { label: 'Grama', colorClass: 'text-emerald-300', Icon: Mountain }
        : baseSurfaceMeta
    : baseSurfaceMeta;
  const SurfaceIcon = surfaceMeta.Icon;
  const compass = getCardinalLabel(telemetry.carHeading);

  // Radial tachometer arc constants (symmetric 222deg sweep around top-center)
  const rpmRadius = 46;
  const rpmArcLen = 178;
  const rpmFillOffset = rpmArcLen * (1 - Math.max(0.04, Math.min(1, telemetry.rpm)));

  // Turbo button circular charge ring constants
  const boostCirc = 2 * Math.PI * 24;
  const boostOffset = boostCirc * (1 - Math.max(0, Math.min(1, telemetry.boostCharge)));

  // Player directional arrow rotation on minimap
  const carDeg = (Math.atan2(Math.sin(telemetry.carHeading), -Math.cos(telemetry.carHeading)) * 180) / Math.PI;
  const carMx = minimapBounds ? Math.max(6, Math.min(94, minimapBounds.mapX(telemetry.carX))) : 50;
  const carMz = minimapBounds ? Math.max(6, Math.min(94, minimapBounds.mapZ(telemetry.carZ))) : 50;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between">
      {/* Subtle minimal prompt during automatic idle showcase camera */}
      {telemetry.idleCinemaActive && (
        <div className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2 rounded-full border border-white/20 bg-[#0b1320]/65 px-4 py-1.5 text-[11px] font-semibold tracking-wide text-white/90 shadow-lg">
          Câmera Cinema · Acelere ou toque para voltar
        </div>
      )}

      {/* TOP BAR TELEMETRY + PACE NOTES + MINIMAP */}
      <div className={`flex items-start justify-between gap-2 px-3 pt-safe transition-opacity duration-500 sm:px-5 ${telemetry.idleCinemaActive ? 'opacity-0' : 'opacity-100'}`}>
        {/* Left: Mode-specific telemetry card */}
        <div className="flex flex-col gap-1 rounded-xl border border-white/15 bg-[#0b1320]/84 px-3 py-2 text-white shadow-lg">
          {isFreeRoam ? (
            <>
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5 text-cyan-300">
                  <Compass className="h-3.5 w-3.5" />
                  <span className="font-display text-sm font-bold leading-none sm:text-base">
                    Mundo Livre
                  </span>
                </div>
                <span className="h-3.5 w-px bg-white/18" aria-hidden="true" />
                <div className="flex items-center gap-1 text-xs font-semibold text-slate-100 tabular-nums">
                  <Route className="h-3.5 w-3.5 text-slate-400" />
                  <span>{telemetry.distanceKm.toFixed(2)} km</span>
                </div>
              </div>
              <div className="flex items-center gap-2 text-[11px] tabular-nums">
                <div className={`flex items-center gap-1 font-medium ${surfaceMeta.colorClass}`}>
                  <SurfaceIcon className="h-3 w-3 shrink-0" />
                  <span>{surfaceMeta.label}</span>
                </div>
                <span className="text-white/25" aria-hidden="true">·</span>
                <div className="flex items-center gap-1 text-slate-300">
                  <Gauge className="h-3 w-3 text-slate-400" />
                  <span>Máx {telemetry.maxSpeedKmh}</span>
                </div>
                {telemetry.driftScore > 0 && (
                  <>
                    <span className="text-white/25" aria-hidden="true">·</span>
                    <div className="flex items-center gap-0.5 font-semibold text-amber-300">
                      <Flame className="h-3 w-3" />
                      <span>{telemetry.driftScore}</span>
                    </div>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <Flag className="h-3.5 w-3.5 text-amber-400" />
                  <span className="font-display text-base font-bold leading-none tabular-nums sm:text-lg">
                    {telemetry.lap}/{telemetry.totalLaps}
                  </span>
                </div>
                <span className="h-3.5 w-px bg-white/18" aria-hidden="true" />
                <div className="flex items-center gap-1.5 text-xs text-slate-100 tabular-nums sm:text-sm">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  <span className="font-semibold">{formatTime(telemetry.currentLapMs)}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 text-[11px] tabular-nums">
                <div className={`flex items-center gap-1 font-medium ${surfaceMeta.colorClass}`}>
                  <SurfaceIcon className="h-3 w-3 shrink-0" />
                  <span>{surfaceMeta.label}</span>
                </div>
                <span className="text-white/25" aria-hidden="true">·</span>
                <div
                  className="flex items-center gap-1"
                  aria-label={`Checkpoint ${telemetry.checkpoint} de ${telemetry.totalCheckpoints}`}
                >
                  {Array.from({ length: telemetry.totalCheckpoints }).map((_, idx) => (
                    <span
                      key={idx}
                      className={`h-1.5 w-1.5 rounded-full ${
                        idx < telemetry.checkpoint ? 'bg-amber-400' : 'bg-white/22'
                      }`}
                    />
                  ))}
                </div>
                {telemetry.driftScore > 0 && (
                  <>
                    <span className="text-white/25" aria-hidden="true">·</span>
                    <div className="flex items-center gap-0.5 font-semibold text-amber-300">
                      <Flame className="h-3 w-3" />
                      <span>{telemetry.driftScore}</span>
                    </div>
                  </>
                )}
              </div>

              {telemetry.bestLapMs !== null && (
                <div className="flex items-center gap-1 text-[10px] font-medium text-emerald-300 tabular-nums">
                  <Trophy className="h-2.5 w-2.5" />
                  <span>Melhor {formatTime(telemetry.bestLapMs)}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Center Top: Compass (Open World) or WRC Pace-Note Turn Warning (Race) */}
        <div className="hidden pt-0.5 sm:block">
          {isFreeRoam ? (
            <div className="flex items-center gap-2 rounded-xl border border-white/15 bg-[#0b1320]/84 px-3 py-1.5 text-white shadow-lg">
              <Compass className="h-4 w-4 text-cyan-300" />
              <span className="font-display text-sm font-bold text-cyan-200">{compass.label}</span>
              <span className="text-[11px] text-slate-400 tabular-nums">{compass.deg}°</span>
            </div>
          ) : (
            <PaceNoteBanner hint={telemetry.turnHint} distanceM={telemetry.turnDistanceM} />
          )}
        </div>

        {/* Right: Enhanced Minimap (with frozen lake & cabins!) + Action Icons */}
        <div className="flex items-start gap-2">
          {minimapBounds && (
            <div className="hidden h-[84px] w-[84px] items-center justify-center rounded-xl border border-white/15 bg-[#0b1320]/86 p-1 shadow-lg sm:flex">
              <svg viewBox="0 0 100 100" className="h-full w-full">
                {/* Frozen reflective lake oval */}
                <ellipse
                  cx={minimapBounds.mapX(telemetry.lakeInfo.x)}
                  cy={minimapBounds.mapZ(telemetry.lakeInfo.z)}
                  rx={Math.max(4, minimapBounds.scaleR(telemetry.lakeInfo.rx))}
                  ry={Math.max(4, minimapBounds.scaleR(telemetry.lakeInfo.rz))}
                  fill={telemetry.isSummer ? 'rgba(14,165,164,0.42)' : 'rgba(56,189,248,0.28)'}
                  stroke={telemetry.isSummer ? 'rgba(94,234,212,0.72)' : 'rgba(125,211,252,0.55)'}
                  strokeWidth="1.2"
                />
                {/* Outer road halo */}
                <path
                  d={minimapBounds.d}
                  fill="none"
                  stroke="rgba(148,163,184,0.25)"
                  strokeWidth="8"
                  strokeLinejoin="round"
                />
                {/* Crisp track line */}
                <path
                  d={minimapBounds.d}
                  fill="none"
                  stroke="rgba(241,245,249,0.75)"
                  strokeWidth="3.6"
                  strokeLinejoin="round"
                />
                {/* Alpine cabin landmarks */}
                {telemetry.cabinPoints.map((c, idx) => (
                  <rect
                    key={idx}
                    x={minimapBounds.mapX(c.x) - 2.3}
                    y={minimapBounds.mapZ(c.z) - 2.3}
                    width="4.6"
                    height="4.6"
                    rx="1"
                    fill="#fbbf24"
                    stroke="#0b1320"
                    strokeWidth="0.9"
                  />
                ))}
                {/* Start / Finish gate marker */}
                <circle
                  cx={minimapBounds.startX}
                  cy={minimapBounds.startZ}
                  r="3.6"
                  fill="#f8fafc"
                  stroke="#0b1320"
                  strokeWidth="1.4"
                />
                {/* Next checkpoint target (race modes only) */}
                {!isFreeRoam && (
                  <circle
                    cx={minimapBounds.mapX(telemetry.nextCheckpointX)}
                    cy={minimapBounds.mapZ(telemetry.nextCheckpointZ)}
                    r="4"
                    fill="#38bdf8"
                    stroke="#0b1320"
                    strokeWidth="1.3"
                  />
                )}
                {/* Player directional arrow */}
                <g transform={`translate(${carMx.toFixed(1)}, ${carMz.toFixed(1)}) rotate(${carDeg.toFixed(1)})`}>
                  <polygon points="0,-7.5 5.2,5.5 0,2.8 -5.2,5.5" fill="#f59e0b" stroke="#0b1320" strokeWidth="1.2" />
                </g>
              </svg>
            </div>
          )}

          <div className="pointer-events-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={onCycleCamera}
              title={`Câmera: ${CAMERA_LABELS[telemetry.cameraMode]}`}
              aria-label="Trocar câmera"
              className="flex h-11 flex-col items-center justify-center rounded-xl border border-white/15 bg-[#0b1320]/84 px-2.5 text-white shadow hover:bg-[#162338] active:scale-95 cursor-pointer"
            >
              <Camera className="h-4 w-4" />
              <span className="mt-0.5 text-[9px] font-semibold leading-none text-slate-300">
                {CAMERA_LABELS[telemetry.cameraMode]}
              </span>
            </button>
            <button
              type="button"
              onClick={onResetCar}
              title={isFreeRoam ? 'Voltar para a pista' : 'Reposicionar na pista'}
              aria-label={isFreeRoam ? 'Voltar para a pista' : 'Reposicionar na pista'}
              className="flex h-11 flex-col items-center justify-center rounded-xl border border-white/15 bg-[#0b1320]/84 px-2.5 text-white shadow hover:bg-[#162338] active:scale-95 cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              {isFreeRoam && (
                <span className="mt-0.5 text-[9px] font-semibold leading-none text-slate-300">Pista</span>
              )}
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={controls.muted ? 'Ativar som' : 'Silenciar'}
              className="hidden h-11 w-11 items-center justify-center rounded-xl border border-white/15 bg-[#0b1320]/84 text-white shadow hover:bg-[#162338] active:scale-95 sm:flex cursor-pointer"
            >
              {controls.muted ? <VolumeX className="h-4.5 w-4.5 text-red-300" /> : <Volume2 className="h-4.5 w-4.5" />}
            </button>
            <button
              type="button"
              onClick={onPause}
              aria-label="Pausar"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/15 bg-[#0b1320]/84 text-white shadow hover:bg-[#162338] active:scale-95 cursor-pointer"
            >
              <Pause className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>
      </div>

      {/* CENTER FEEDBACK */}
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4">
        {/* Mobile pace-note (race mode only) */}
        {!isFreeRoam && (
          <div className="mb-auto mt-1 sm:hidden">
            <PaceNoteBanner hint={telemetry.turnHint} distanceM={telemetry.turnDistanceM} />
          </div>
        )}

        {/* Countdown 3-2-1 */}
        {!isFreeRoam && telemetry.countdownValue > 0 && telemetry.raceTimeMs < 100 && (
          <div className="font-display text-7xl font-bold text-white drop-shadow-[0_6px_28px_rgba(0,0,0,0.75)] sm:text-8xl">
            {telemetry.countdownValue}
          </div>
        )}

        {/* GO! flash right after countdown */}
        {!isFreeRoam && telemetry.goFlash && (
          <div className="font-display text-6xl font-bold tracking-wider text-emerald-400 drop-shadow-[0_6px_28px_rgba(0,0,0,0.85)] sm:text-7xl">
            VAI!
          </div>
        )}

        {/* Wrong-way warning */}
        {!isFreeRoam && telemetry.wrongWay && (
          <div className="flex items-center gap-2 rounded-xl border border-red-300/60 bg-red-600/92 px-4 py-1.5 font-display text-base font-bold text-white shadow-xl">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <span>Sentido contrário</span>
          </div>
        )}

        {/* Transient lap / checkpoint confirmation */}
        {!isFreeRoam && !telemetry.wrongWay && telemetry.lapFlash && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-300/70 bg-[#0b1320]/90 px-4 py-1.5 font-display text-base font-bold text-amber-300 shadow-xl">
            <Trophy className="h-4.5 w-4.5" />
            <span>
              Volta concluída
              {telemetry.lastLapMs ? ` · ${formatTime(telemetry.lastLapMs)}` : ''}
            </span>
          </div>
        )}
        {!isFreeRoam && !telemetry.wrongWay && !telemetry.lapFlash && telemetry.checkpointFlash && (
          <div className="flex items-center gap-1.5 rounded-lg border border-sky-300/50 bg-[#0b1320]/84 px-3 py-1 text-xs font-bold text-sky-200 shadow">
            <Flag className="h-3.5 w-3.5 text-sky-300" />
            <span>
              Checkpoint {telemetry.checkpoint}/{telemetry.totalCheckpoints}
            </span>
          </div>
        )}

        {/* Subtle off-track alert (race mode only) */}
        {!isFreeRoam && !telemetry.wrongWay && telemetry.offTrack && !telemetry.lapFlash && !telemetry.checkpointFlash && (
          <div className="flex items-center gap-1.5 rounded-lg border border-amber-300/40 bg-[#0b1320]/78 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            <span>Fora da pista</span>
          </div>
        )}

        {/* Live Drift Counter with combo multiplier & style rank */}
        {!telemetry.idleCinemaActive && !telemetry.wrongWay && telemetry.activeDrift >= 20 && (
          <div className="flex flex-col items-center">
            <div className="flex items-center gap-1.5">
              <Flame className="h-5 w-5 text-amber-400 drop-shadow" />
              <span className="font-display text-2xl font-bold text-amber-400 drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)] tabular-nums">
                +{telemetry.activeDrift}
              </span>
              {telemetry.driftCombo > 1 && (
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-display text-xs font-extrabold leading-none text-[#0b1320] shadow">
                  x{telemetry.driftCombo}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold text-white drop-shadow tabular-nums">
              {telemetry.driftAngleDeg >= 38
                ? 'Drift Insano'
                : telemetry.driftAngleDeg >= 26
                  ? 'Drift Top'
                  : 'Drift'}{' '}
              {telemetry.driftAngleDeg}°
            </span>
          </div>
        )}

        <div className="mt-auto" />
      </div>

      {/* BOTTOM ZONE: Touch Steering (Left) + Radial Tachometer/Speedo (Center) + Pedals (Right) */}
      <div className={`flex items-end justify-between gap-2 px-3 pb-safe transition-opacity duration-500 sm:px-6 ${telemetry.idleCinemaActive ? 'opacity-0' : 'opacity-100'}`}>
        {/* LEFT THUMB ZONE: Steering */}
        <div className="pointer-events-auto flex items-end gap-2.5">
          {controls.steeringMode === 'buttons' && (
            <>
              <button
                type="button"
                aria-label="Virar à esquerda"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  steerLeftHeld.current = true;
                  setLeftActive(true);
                }}
                onPointerUp={() => {
                  steerLeftHeld.current = false;
                  setLeftActive(false);
                }}
                onPointerCancel={() => {
                  steerLeftHeld.current = false;
                  setLeftActive(false);
                }}
                className={`touch-control flex h-16 w-16 flex-col items-center justify-center rounded-2xl border shadow-lg transition-transform active:scale-95 sm:h-[74px] sm:w-[74px] cursor-pointer ${
                  leftActive
                    ? 'border-amber-300 bg-amber-500 text-[#0b1320]'
                    : 'border-white/22 bg-[#0b1320]/80 text-white'
                }`}
              >
                <ChevronLeft className="h-10 w-10 stroke-[2.5]" />
              </button>
              <button
                type="button"
                aria-label="Virar à direita"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  steerRightHeld.current = true;
                  setRightActive(true);
                }}
                onPointerUp={() => {
                  steerRightHeld.current = false;
                  setRightActive(false);
                }}
                onPointerCancel={() => {
                  steerRightHeld.current = false;
                  setRightActive(false);
                }}
                className={`touch-control flex h-16 w-16 flex-col items-center justify-center rounded-2xl border shadow-lg transition-transform active:scale-95 sm:h-[74px] sm:w-[74px] cursor-pointer ${
                  rightActive
                    ? 'border-amber-300 bg-amber-500 text-[#0b1320]'
                    : 'border-white/22 bg-[#0b1320]/80 text-white'
                }`}
              >
                <ChevronRight className="h-10 w-10 stroke-[2.5]" />
              </button>
            </>
          )}

          {controls.steeringMode === 'wheel' && (
            <div
              ref={wheelRef}
              onPointerDown={(e) => {
                wheelPointerId.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                handleWheelMove(e.clientX);
              }}
              onPointerMove={(e) => {
                if (wheelPointerId.current === e.pointerId) handleWheelMove(e.clientX);
              }}
              onPointerUp={() => {
                wheelPointerId.current = null;
                setWheelAngle(0);
                onTouchInput({ steer: 0 });
              }}
              onPointerCancel={() => {
                wheelPointerId.current = null;
                setWheelAngle(0);
                onTouchInput({ steer: 0 });
              }}
              className="touch-control flex h-28 w-28 items-center justify-center rounded-full shadow-xl cursor-pointer sm:h-32 sm:w-32"
              style={{ transform: `rotate(${wheelAngle}deg)` }}
            >
              {/* Symmetric WRC 3-Spoke Steering Wheel SVG */}
              <svg viewBox="0 0 120 120" className="h-full w-full" aria-hidden="true">
                <circle cx="60" cy="60" r="49" fill="rgba(11,19,32,0.75)" stroke="#cbd5e1" strokeWidth="10" />
                <circle cx="60" cy="60" r="49" fill="none" stroke="#0f172a" strokeWidth="10" strokeDasharray="2 6" opacity="0.28" />
                {/* 12-o'clock rally center marker */}
                <rect x="55.5" y="6" width="9" height="10.5" rx="2" fill="#f59e0b" />
                {/* Sculpted brushed aluminum spokes */}
                <path d="M16 55 H104 V65 H16 Z" fill="#334155" />
                <path d="M53.5 62 H66.5 L64.5 104 H55.5 Z" fill="#334155" />
                <circle cx="32" cy="60" r="2.6" fill="#0b1320" />
                <circle cx="88" cy="60" r="2.6" fill="#0b1320" />
                <circle cx="60" cy="87" r="2.6" fill="#0b1320" />
                {/* Center horn hub */}
                <circle cx="60" cy="60" r="14.5" fill="#0b1320" stroke="#94a3b8" strokeWidth="2.5" />
                <circle cx="60" cy="60" r="5" fill="#f59e0b" />
              </svg>
            </div>
          )}

          {controls.steeringMode === 'tilt' && (
            <div className="flex items-center gap-2 rounded-xl border border-white/15 bg-[#0b1320]/82 px-3 py-2 text-xs text-slate-200 shadow">
              <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
              <span>Incline o aparelho</span>
            </div>
          )}
        </div>

        {/* CENTER: Radial Arc Tachometer + Digital Speedometer + Gear + Boost */}
        <div className="flex flex-col items-center rounded-2xl border border-white/15 bg-[#0b1320]/86 px-3 pb-2 pt-1.5 text-white shadow-xl">
          <div className="relative flex h-[74px] w-[118px] items-end justify-center sm:h-[82px] sm:w-[132px]">
            <svg viewBox="0 0 120 80" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
              <circle
                cx="60"
                cy="60"
                r={rpmRadius}
                fill="none"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={`${rpmArcLen} 400`}
                transform="rotate(159 60 60)"
              />
              <circle
                cx="60"
                cy="60"
                r={rpmRadius}
                fill="none"
                stroke={isRedline ? '#ef4444' : telemetry.rpm > 0.65 ? '#f59e0b' : '#38bdf8'}
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={`${rpmArcLen} 400`}
                strokeDashoffset={rpmFillOffset}
                transform="rotate(159 60 60)"
                style={{ transition: 'stroke-dashoffset 60ms linear, stroke 100ms ease' }}
              />
            </svg>

            {isRedline && (
              <span
                className="absolute left-1/2 top-2.5 h-2 w-2 -translate-x-1/2 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]"
                aria-hidden="true"
              />
            )}

            <div className="relative z-10 flex flex-col items-center pb-0.5">
              <span className="font-display text-3xl font-bold leading-none tabular-nums sm:text-4xl">
                {telemetry.speedKmh}
              </span>
              <div className="mt-0.5 flex items-center gap-1.5">
                <span className="text-[10px] font-medium text-slate-300">km/h</span>
                <span
                  className={`flex h-5 min-w-[20px] items-center justify-center rounded px-1 font-display text-xs font-bold tabular-nums ${
                    isRedline
                      ? 'bg-red-500 text-white'
                      : 'border border-amber-400/35 bg-amber-400/20 text-amber-300'
                  }`}
                >
                  {telemetry.gear === -1 ? 'R' : telemetry.gear}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-1 flex w-[108px] items-center gap-1.5 sm:w-[122px]">
            <Flame className={`h-3 w-3 shrink-0 ${visualBoost ? 'text-cyan-300' : 'text-slate-400'}`} />
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full"
                style={{
                  width: '100%',
                  transform: `scaleX(${telemetry.boostCharge})`,
                  transformOrigin: 'left',
                  backgroundColor: visualBoost ? '#22d3ee' : '#38bdf8',
                }}
              />
            </div>
          </div>

          {/* Compact Mobile Minimap Strip (visible under sm breakpoint) */}
          {minimapBounds && (
            <div className="mt-1 flex items-center gap-1.5 sm:hidden">
              <svg viewBox="0 0 100 100" className="h-6 w-6 opacity-95" aria-hidden="true">
                <ellipse
                  cx={minimapBounds.mapX(telemetry.lakeInfo.x)}
                  cy={minimapBounds.mapZ(telemetry.lakeInfo.z)}
                  rx={Math.max(5, minimapBounds.scaleR(telemetry.lakeInfo.rx))}
                  ry={Math.max(5, minimapBounds.scaleR(telemetry.lakeInfo.rz))}
                  fill={telemetry.isSummer ? 'rgba(14,165,164,0.55)' : 'rgba(56,189,248,0.4)'}
                />
                <path d={minimapBounds.d} fill="none" stroke="rgba(226,232,240,0.65)" strokeWidth="8" strokeLinejoin="round" />
                <circle cx={carMx} cy={carMz} r="10" fill="#f59e0b" />
              </svg>
              <span className="text-[10px] font-medium text-slate-300 tabular-nums">
                {isFreeRoam ? compass.label : `${Math.round(telemetry.progress * 100)}%`}
              </span>
            </div>
          )}
        </div>

        {/* RIGHT THUMB ZONE: Turbo + Hydraulic Handbrake + Brake Pedal + Gas Pedal */}
        <div className="pointer-events-auto flex items-end gap-2">
          {/* Secondary stack: Turbo (exact geometry + radial ring) + Handbrake lever */}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              aria-label="Turbo"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setBoostActive(true);
                onTouchInput({ boost: true });
              }}
              onPointerUp={() => {
                setBoostActive(false);
                onTouchInput({ boost: false });
              }}
              onPointerCancel={() => {
                setBoostActive(false);
                onTouchInput({ boost: false });
              }}
              className={`touch-control relative flex h-14 w-14 flex-col items-center justify-center rounded-full border shadow-lg transition-transform active:scale-95 cursor-pointer ${
                visualBoost
                  ? 'border-cyan-200 bg-cyan-400 text-[#0b1320]'
                  : telemetry.boostCharge > 0.2
                  ? 'border-cyan-400/45 bg-[#0b1320]/84 text-cyan-200'
                  : 'border-white/15 bg-[#0b1320]/70 text-slate-400'
              }`}
            >
              <svg viewBox="0 0 56 56" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" aria-hidden="true">
                <circle cx="28" cy="28" r="24" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="2.8" />
                <circle
                  cx="28"
                  cy="28"
                  r="24"
                  fill="none"
                  stroke={visualBoost ? '#0b1320' : '#22d3ee'}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeDasharray={boostCirc}
                  strokeDashoffset={boostOffset}
                />
              </svg>
              <TurboIcon active={visualBoost} />
            </button>

            <button
              type="button"
              aria-label="Freio de mão"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setHandbrakeActive(true);
                onTouchInput({ handbrake: true });
              }}
              onPointerUp={() => {
                setHandbrakeActive(false);
                onTouchInput({ handbrake: false });
              }}
              onPointerCancel={() => {
                setHandbrakeActive(false);
                onTouchInput({ handbrake: false });
              }}
              className={`touch-control flex h-14 w-14 flex-col items-center justify-center rounded-xl border shadow-lg transition-transform active:scale-95 cursor-pointer ${
                visualHandbrake
                  ? 'border-amber-200 bg-amber-500 text-[#0b1320]'
                  : 'border-white/20 bg-[#0b1320]/82 text-amber-300'
              }`}
            >
              <HandbrakeIcon active={visualHandbrake} />
              <span className="text-[8px] font-bold leading-none opacity-90">DRIFT</span>
            </button>
          </div>

          {/* Wide Automotive Brake Pedal */}
          <button
            type="button"
            aria-label="Freio"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setBrakeActive(true);
              onTouchInput({ brake: 1 });
            }}
            onPointerUp={() => {
              setBrakeActive(false);
              onTouchInput({ brake: 0 });
            }}
            onPointerCancel={() => {
              setBrakeActive(false);
              onTouchInput({ brake: 0 });
            }}
            className={`touch-control relative flex h-[74px] w-16 flex-col items-center justify-center overflow-hidden rounded-2xl border shadow-lg transition-transform active:translate-y-0.5 active:scale-95 sm:h-[84px] sm:w-[70px] cursor-pointer ${
              visualBrake
                ? 'border-red-300 bg-red-600 text-white'
                : 'border-white/22 bg-[#0b1320]/84 text-red-300'
            }`}
          >
            <span
              className={`absolute inset-x-2.5 top-1.5 h-1 rounded-full ${
                visualBrake ? 'bg-red-100' : 'bg-red-500/35'
              }`}
              aria-hidden="true"
            />
            <BrakePedalIcon active={visualBrake} />
            <span className="mt-1 text-[9px] font-bold leading-none opacity-90">FREIO</span>
          </button>

          {/* Tall Machined Gas Pedal */}
          <button
            type="button"
            aria-label="Acelerador"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setGasActive(true);
              onTouchInput({ throttle: 1 });
            }}
            onPointerUp={() => {
              setGasActive(false);
              onTouchInput({ throttle: 0 });
            }}
            onPointerCancel={() => {
              setGasActive(false);
              onTouchInput({ throttle: 0 });
            }}
            className={`touch-control relative flex h-[106px] w-[68px] flex-col items-center justify-center overflow-hidden rounded-2xl border shadow-lg transition-transform active:translate-y-0.5 active:scale-95 sm:h-[118px] sm:w-[76px] cursor-pointer ${
              visualGas
                ? 'border-emerald-200 bg-emerald-500 text-[#0b1320]'
                : 'border-white/25 bg-[#0b1320]/84 text-emerald-300'
            }`}
          >
            <span
              className="pointer-events-none absolute inset-y-2.5 right-1.5 w-1 overflow-hidden rounded-full bg-white/15"
              aria-hidden="true"
            >
              <span
                className={`block h-full w-full rounded-full ${visualGas ? 'bg-white' : 'bg-emerald-400/55'}`}
                style={{
                  transform: `scaleY(${Math.max(0.08, visualGas ? 1 : telemetry.throttleInput)})`,
                  transformOrigin: 'bottom',
                }}
              />
            </span>
            <GasPedalIcon active={visualGas} />
            <span className="mt-1 text-[9px] font-bold leading-none opacity-90">
              {controls.autoGas ? 'AUTO' : 'GÁS'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
