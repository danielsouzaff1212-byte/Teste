import React from 'react';
import { X } from 'lucide-react';
import type {
  ColorGradePreset,
  ControlSettings,
  GraphicsSettings,
  SteeringMode,
  TimeOfDay,
} from '../game/types';

interface GraphicsPanelProps {
  open: boolean;
  graphics: GraphicsSettings;
  controls: ControlSettings;
  onClose: () => void;
  onGraphicsChange: (next: GraphicsSettings) => void;
  onControlsChange: (next: ControlSettings) => void;
  onRequestTiltPermission: () => void;
}

const ToggleRow: React.FC<{
  label: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}> = ({ label, description, checked, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    className="flex w-full items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-left transition-colors hover:bg-white/10 cursor-pointer"
  >
    <div>
      <div className="text-xs font-semibold text-white">{label}</div>
      <div className="text-[11px] text-slate-400">{description}</div>
    </div>
    <span
      className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
        checked ? 'bg-amber-500 justify-end' : 'bg-slate-600 justify-start'
      }`}
    >
      <span className="h-5 w-5 rounded-full bg-white shadow" />
    </span>
  </button>
);

export const GraphicsPanel: React.FC<GraphicsPanelProps> = ({
  open,
  graphics,
  controls,
  onClose,
  onGraphicsChange,
  onControlsChange,
  onRequestTiltPermission,
}) => {
  if (!open) return null;

  const setG = <K extends keyof GraphicsSettings>(key: K, val: GraphicsSettings[K]) => {
    onGraphicsChange({ ...graphics, [key]: val });
  };
  const setC = <K extends keyof ControlSettings>(key: K, val: ControlSettings[K]) => {
    onControlsChange({ ...controls, [key]: val });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/15 bg-[#0b1320] text-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
          <div>
            <h2 className="font-display text-lg font-bold">Gráficos e Controles</h2>
            <p className="text-xs text-slate-400">
              PBR procedural com mapa de normais, rugosidade, oclusão de ambiente e HDRI ativos
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-white hover:bg-white/15 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid gap-5 overflow-y-auto p-5 sm:grid-cols-2">
          {/* Graphics column */}
          <div className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-amber-400">Iluminação HDRI e Efeitos</h3>

            <div>
              <div className="mb-1.5 text-[11px] text-slate-300">Céu HDRI (Horário)</div>
              <div className="flex gap-1 rounded-lg bg-white/5 p-1">
                {([
                  { id: 'dawn', label: 'Alvorada' },
                  { id: 'noon', label: 'Meio-Dia' },
                  { id: 'sunset', label: 'Pôr do Sol' },
                ] as Array<{ id: TimeOfDay; label: string }>).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setG('timeOfDay', t.id)}
                    className={`h-9 flex-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      graphics.timeOfDay === t.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] text-slate-300">Correção de Cores</div>
              <div className="flex gap-1 rounded-lg bg-white/5 p-1">
                {([
                  { id: 'cinematic', label: 'Cinema' },
                  { id: 'arctic_cold', label: 'Frio Ártico' },
                  { id: 'nordic_gold', label: 'Ouro' },
                ] as Array<{ id: ColorGradePreset; label: string }>).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setG('colorGrading', c.id)}
                    className={`h-9 flex-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      graphics.colorGrading === c.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            <ToggleRow
              label="Sombras suaves"
              description="PCFSoftShadowMap dinâmico no carro e pinheiros"
              checked={graphics.softShadows}
              onToggle={() => setG('softShadows', !graphics.softShadows)}
            />
            <ToggleRow
              label="Reflexo planar"
              description="Reflexo em tempo real no lago congelado"
              checked={graphics.planarReflections}
              onToggle={() => setG('planarReflections', !graphics.planarReflections)}
            />
            <ToggleRow
              label="Dispersão de luz"
              description="Espalhamento atmosférico e raios solares"
              checked={graphics.lightScattering}
              onToggle={() => setG('lightScattering', !graphics.lightScattering)}
            />
            <ToggleRow
              label="Desfoque de movimento"
              description="Motion blur direcional em alta velocidade"
              checked={graphics.motionBlur}
              onToggle={() => setG('motionBlur', !graphics.motionBlur)}
            />
            <ToggleRow
              label="Partículas"
              description="Neve levantada pelos pneus e nevasca"
              checked={graphics.particles}
              onToggle={() => setG('particles', !graphics.particles)}
            />

            <div className="space-y-1 pt-1">
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Exposição ACES</span>
                <span className="tabular-nums">{graphics.exposure.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.8}
                max={1.35}
                step={0.01}
                value={graphics.exposure}
                onChange={(e) => setG('exposure', Number(e.target.value))}
                className="rally-slider"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Intensidade do Desfoque</span>
                <span className="tabular-nums">{Math.round(graphics.motionBlurIntensity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={1.0}
                step={0.05}
                value={graphics.motionBlurIntensity}
                onChange={(e) => setG('motionBlurIntensity', Number(e.target.value))}
                className="rally-slider"
              />
            </div>
          </div>

          {/* Mobile Controls column */}
          <div className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-amber-400">Controles Mobile (Android e iOS)</h3>

            <div>
              <div className="mb-1.5 text-[11px] text-slate-300">Modo de Direção</div>
              <div className="flex gap-1 rounded-lg bg-white/5 p-1">
                {([
                  { id: 'buttons', label: 'Botões' },
                  { id: 'wheel', label: 'Volante' },
                  { id: 'tilt', label: 'Inclinar' },
                ] as Array<{ id: SteeringMode; label: string }>).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      if (m.id === 'tilt') onRequestTiltPermission();
                      setC('steeringMode', m.id);
                    }}
                    className={`h-9 flex-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      controls.steeringMode === m.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Sensibilidade da Direção</span>
                <span className="tabular-nums">{controls.steeringSensitivity.toFixed(1)}x</span>
              </div>
              <input
                type="range"
                min={0.6}
                max={1.6}
                step={0.1}
                value={controls.steeringSensitivity}
                onChange={(e) => setC('steeringSensitivity', Number(e.target.value))}
                className="rally-slider"
              />
            </div>

            <ToggleRow
              label="Aceleração automática"
              description="Facilita pilotar com uma mão no celular"
              checked={controls.autoGas}
              onToggle={() => setC('autoGas', !controls.autoGas)}
            />
            <ToggleRow
              label="Vibração tátil"
              description="Feedback em impactos e derrapagens"
              checked={controls.haptics}
              onToggle={() => setC('haptics', !controls.haptics)}
            />
            <ToggleRow
              label="Sem som"
              description="Silenciar motor, turbo e vento alpino"
              checked={controls.muted}
              onToggle={() => setC('muted', !controls.muted)}
            />

            <div className="mt-2 rounded-lg border border-white/10 bg-white/5 p-3 text-xs text-slate-300">
              <div className="mb-1 font-semibold text-white">Atalhos no teclado</div>
              <p className="leading-relaxed text-slate-400">
                WASD ou Setas para dirigir · Espaço para freio de mão · Shift para turbo · C para câmera · R para voltar à pista · Esc para pausar.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
