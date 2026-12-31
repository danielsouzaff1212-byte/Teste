import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Compass, Play, SlidersHorizontal, Timer, Volume2, VolumeX } from 'lucide-react';
import {
  CAR_MODELS,
  PAINT_COLORS,
  STAGES,
  WHEEL_COLORS,
  type BestRecords,
  type CarConfig,
  type LiveryPattern,
  type PaintFinish,
  type RaceType,
  type SpoilerStyle,
  type StageId,
  type WheelStyle,
} from '../game/types';

interface GarageOverlayProps {
  carConfig: CarConfig;
  stageId: StageId;
  records: BestRecords;
  muted: boolean;
  onCarChange: (next: CarConfig) => void;
  onStageChange: (stage: StageId) => void;
  onStartRace: (type: RaceType) => void;
  onOpenSettings: () => void;
  onToggleMute: () => void;
}

type DockTab = 'modelo' | 'pintura' | 'visual' | 'ajuste' | 'pista';

function formatMs(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '--:--.--';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const hundredths = Math.floor((ms % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

export const GarageOverlay: React.FC<GarageOverlayProps> = ({
  carConfig,
  stageId,
  records,
  muted,
  onCarChange,
  onStageChange,
  onStartRace,
  onOpenSettings,
  onToggleMute,
}) => {
  const [tab, setTab] = useState<DockTab>('modelo');
  const [collapsed, setCollapsed] = useState(false);

  const stageRecord = records[stageId];
  const activeStage = STAGES.find((s) => s.id === stageId) ?? STAGES[0];
  const activeModel = CAR_MODELS.find((m) => m.id === carConfig.model) ?? CAR_MODELS[0];

  const update = <K extends keyof CarConfig>(key: K, value: CarConfig[K]) => {
    onCarChange({ ...carConfig, [key]: value });
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between">
      {/* Top minimal bar */}
      <header className="pointer-events-auto flex items-center justify-between gap-4 px-4 pt-safe pb-2 sm:px-6">
        <div className="flex flex-col">
          <h1 className="font-display text-xl font-bold tracking-wide text-white drop-shadow sm:text-2xl whitespace-nowrap shrink-0">
            Nordkapp Rally
          </h1>
          <div className="flex items-center gap-2 text-xs text-slate-200/90 drop-shadow">
            <span>{activeStage.name}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">Recorde {formatMs(stageRecord?.bestLapMs)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Ativar som' : 'Silenciar'}
            className="flex h-11 w-11 items-center justify-center rounded-lg border border-white/15 bg-[#0b1320]/80 text-white transition-colors hover:bg-[#162338] cursor-pointer"
          >
            {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex h-11 items-center gap-2 rounded-lg border border-white/15 bg-[#0b1320]/80 px-3.5 text-sm font-medium text-white transition-colors hover:bg-[#162338] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="h-4 w-4 text-amber-400" />
            <span className="hidden sm:inline">Gráficos e Controles</span>
            <span className="sm:hidden">Ajustes</span>
          </button>
        </div>
      </header>

      {/* Unobstructed center viewport for orbiting/dragging the 3D car */}
      <div className="flex-1" />

      {/* Unified Collapsible Bottom Customization Dock */}
      <div className="pointer-events-auto flex flex-col items-center px-2 pb-safe sm:px-4">
        {/* Collapse toggle + Primary Launch CTA strip */}
        <div className="mb-2 flex w-full max-w-[920px] items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Mostrar Garagem' : 'Ocultar Garagem'}
            className="flex h-11 items-center gap-1.5 rounded-lg border border-white/15 bg-[#0b1320]/88 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-[#162338] whitespace-nowrap shrink-0 cursor-pointer"
          >
            {collapsed ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            <span className="hidden sm:inline">{collapsed ? 'Mostrar Garagem' : 'Ocultar'}</span>
          </button>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => onStartRace('free_roam')}
              className="flex h-11 items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-[#0b1320]/88 px-3 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20 whitespace-nowrap shrink-0 cursor-pointer sm:px-3.5 sm:text-sm"
            >
              <Compass className="h-4 w-4 text-cyan-300" />
              <span>Mundo Livre</span>
            </button>
            <button
              type="button"
              onClick={() => onStartRace('time_trial')}
              className="flex h-11 items-center gap-1.5 rounded-lg border border-white/20 bg-[#0b1320]/88 px-3 text-xs font-semibold text-white transition-colors hover:bg-[#162338] whitespace-nowrap shrink-0 cursor-pointer sm:px-3.5 sm:text-sm"
            >
              <Timer className="h-4 w-4 text-amber-400" />
              <span className="hidden sm:inline">Contra-relógio</span>
              <span className="sm:hidden">1 Volta</span>
            </button>
            <button
              type="button"
              onClick={() => onStartRace('rally')}
              className="flex h-11 items-center gap-1.5 rounded-lg bg-amber-500 px-4 text-sm font-bold text-[#0b1320] shadow-lg transition-colors hover:bg-amber-400 whitespace-nowrap shrink-0 cursor-pointer sm:px-5"
            >
              <Play className="h-4 w-4 fill-current" />
              <span>Correr</span>
            </button>
          </div>
        </div>

        {/* Dock container */}
        {!collapsed && (
          <section className="w-full max-w-[920px] rounded-xl border border-white/12 bg-[#0b1320]/88 p-3 text-white shadow-2xl sm:p-4">
            {/* Segmented Tab Bar */}
            <div className="no-scrollbar mb-3 flex items-center gap-1 overflow-x-auto border-b border-white/10 pb-2">
              {([
                { id: 'modelo', label: 'Modelo' },
                { id: 'pintura', label: 'Pintura' },
                { id: 'visual', label: 'Visual' },
                { id: 'ajuste', label: 'Ajuste' },
                { id: 'pista', label: 'Pista' },
              ] as Array<{ id: DockTab; label: string }>).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`h-9 rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    tab === t.id
                      ? 'bg-amber-500 text-[#0b1320]'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
              <div className="ml-auto hidden pl-3 text-xs text-slate-400 sm:block whitespace-nowrap">
                {activeModel.name} · {activeModel.powerHp} cv · {activeModel.weightKg} kg
              </div>
            </div>

            {/* Tab Contents */}
            <div className="no-scrollbar overflow-x-auto">
              {tab === 'modelo' && (
                <div className="grid min-w-[520px] grid-cols-3 gap-2.5">
                  {CAR_MODELS.map((m) => {
                    const selected = carConfig.model === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => update('model', m.id)}
                        className={`flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-amber-400 bg-amber-500/15 text-white'
                            : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        <span className="font-display text-sm font-bold">{m.name}</span>
                        <span className="mt-0.5 text-[11px] text-slate-300">{m.tagline}</span>
                        <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                          <span>{m.powerHp} cv</span>
                          <span aria-hidden="true">·</span>
                          <span>{m.weightKg} kg</span>
                          <span aria-hidden="true">·</span>
                          <span>Aderência {m.gripRating}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {tab === 'pintura' && (
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {PAINT_COLORS.map((c) => {
                      const active = carConfig.color.toLowerCase() === c.hex.toLowerCase();
                      return (
                        <button
                          key={c.id}
                          type="button"
                          title={c.label}
                          aria-label={c.label}
                          onClick={() =>
                            onCarChange({
                              ...carConfig,
                              color: c.hex,
                              accentColor: c.accent,
                            })
                          }
                          className={`h-10 w-10 shrink-0 rounded-lg border-2 transition-transform active:scale-95 cursor-pointer ${
                            active ? 'border-amber-400 scale-105' : 'border-white/25'
                          }`}
                          style={{ backgroundColor: c.hex }}
                        />
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'metallic', label: 'Metálico' },
                        { id: 'matte', label: 'Fosco' },
                        { id: 'pearl', label: 'Perolado' },
                      ] as Array<{ id: PaintFinish; label: string }>).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => update('finish', f.id)}
                          className={`h-8 rounded px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.finish === f.id ? 'bg-white text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'clean', label: 'Liso' },
                        { id: 'stripes', label: 'Faixas' },
                        { id: 'chevron', label: 'Chevron' },
                        { id: 'duotone', label: 'Bicolor' },
                      ] as Array<{ id: LiveryPattern; label: string }>).map((l) => (
                        <button
                          key={l.id}
                          type="button"
                          onClick={() => update('livery', l.id)}
                          className={`h-8 rounded px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.livery === l.id ? 'bg-white text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {l.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'visual' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Aerofólio</div>
                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'none', label: 'Nenhum' },
                        { id: 'lip', label: 'Lip' },
                        { id: 'wrc', label: 'WRC' },
                        { id: 'gt_dual', label: 'GT Duplo' },
                      ] as Array<{ id: SpoilerStyle; label: string }>).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => update('spoiler', s.id)}
                          className={`h-8 flex-1 rounded px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.spoiler === s.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Rodas e Cor</div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={carConfig.wheelStyle}
                        onChange={(e) => update('wheelStyle', e.target.value as WheelStyle)}
                        className="h-10 flex-1 rounded-lg border border-white/15 bg-[#111c2e] px-2.5 text-xs font-medium text-white outline-none focus:border-amber-400"
                      >
                        <option value="multispoke">Multi-Raio Rally</option>
                        <option value="turbofan">Turbofan</option>
                        <option value="five_spoke">5 Raios</option>
                        <option value="beadlock">Beadlock Off-Road</option>
                      </select>
                      {WHEEL_COLORS.map((wc) => (
                        <button
                          key={wc.id}
                          type="button"
                          title={wc.label}
                          aria-label={wc.label}
                          onClick={() => update('wheelColor', wc.hex)}
                          className={`h-8 w-8 shrink-0 rounded-md border-2 cursor-pointer ${
                            carConfig.wheelColor === wc.hex ? 'border-amber-400' : 'border-white/25'
                          }`}
                          style={{ backgroundColor: wc.hex }}
                        />
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Acessórios</div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => update('roofLightBar', !carConfig.roofLightBar)}
                        className={`h-10 flex-1 rounded-lg border px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          carConfig.roofLightBar
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-white/15 bg-white/5 text-slate-300'
                        }`}
                      >
                        LED Teto
                      </button>
                      <button
                        type="button"
                        onClick={() => update('mudflaps', !carConfig.mudflaps)}
                        className={`h-10 flex-1 rounded-lg border px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                          carConfig.mudflaps
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-white/15 bg-white/5 text-slate-300'
                        }`}
                      >
                        Para-barro
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          update('headlightColor', carConfig.headlightColor === 'rally_yellow' ? 'xenon' : 'rally_yellow')
                        }
                        className="h-10 flex-1 rounded-lg border border-white/15 bg-white/5 px-2 text-xs font-medium text-white hover:bg-white/10 whitespace-nowrap cursor-pointer"
                      >
                        {carConfig.headlightColor === 'rally_yellow' ? 'Farol Amarelo' : 'Farol Xenon'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'ajuste' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Motor / Turbo</div>
                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'stock', label: 'Original' },
                        { id: 'stage1', label: 'Stage 1' },
                        { id: 'stage2', label: 'Stage 2' },
                      ] as const).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => update('engineTune', p.id)}
                          className={`h-8 flex-1 rounded px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.engineTune === p.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Pneus de Inverno</div>
                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'ice_spikes', label: 'Cravos' },
                        { id: 'snow_soft', label: 'Neve' },
                        { id: 'mixed', label: 'Misto' },
                      ] as const).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => update('tires', p.id)}
                          className={`h-8 flex-1 rounded px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.tires === p.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] font-medium text-slate-400">Suspensão</div>
                    <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
                      {([
                        { id: 'low', label: 'Baixa' },
                        { id: 'rally', label: 'Rally' },
                        { id: 'high', label: 'Alta' },
                      ] as const).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => update('suspension', p.id)}
                          className={`h-8 flex-1 rounded px-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            carConfig.suspension === p.id ? 'bg-amber-500 text-[#0b1320]' : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {tab === 'pista' && (
                <div className="grid min-w-[360px] grid-cols-2 gap-2.5">
                  {STAGES.map((st) => {
                    const selected = stageId === st.id;
                    const rec = records[st.id];
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => onStageChange(st.id)}
                        className={`flex flex-col items-start rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-amber-400 bg-amber-500/15 text-white'
                            : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="font-display text-sm font-bold">{st.name}</span>
                          <span className="text-[11px] text-amber-300">{st.difficulty}</span>
                        </div>
                        <span className="mt-0.5 text-[11px] text-slate-300">{st.surfaceLabel}</span>
                        <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                          <span>{st.region}</span>
                          <span aria-hidden="true">·</span>
                          <span>{st.lengthLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>Volta {formatMs(rec?.bestLapMs)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
