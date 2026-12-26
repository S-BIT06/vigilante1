import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Download, GitBranch, PauseOctagon, RefreshCw } from 'lucide-react';
import type { MainEngineSummary, ShiftSummary, TelemetryNode } from './types';

interface InspectorDrawerProps {
  node: TelemetryNode;
  runningShift: ShiftSummary | null;
  mainEngine: MainEngineSummary | null;
  stopping: boolean;
  migrating: boolean;
  onStopSafely: (shiftId: string) => void;
  onRunMigrations: () => void;
}

const TONE_COLOR_MAP: Record<NonNullable<TelemetryNode['metrics'][number]['tone']>, string> = {
  default: '#F5F2EB',
  gold: '#FFD07B',
  pass: '#34D399',
  fail: '#E05A5A',
};

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  node,
  runningShift,
  mainEngine,
  stopping,
  migrating,
  onStopSafely,
  onRunMigrations,
}) => {
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - node.gaugePercent / 100);

  return (
    <aside
      aria-label="Developer subsystem inspector"
      className="hud-panel chamfer-box flex flex-col justify-between border-[#3F3421] bg-[#09090B]/92 p-5"
    >
      <div>
        {/* Selected Node Heading */}
        <div className="border-b border-[#22201C] pb-3">
          <h2 className="font-display text-base tracking-[0.11em] text-[#F5F2EB] sm:text-lg">
            {node.title}
          </h2>
          <p className="mt-0.5 truncate font-mono-tabular text-[11px] text-[#9A968E]">
            {node.subtitle}
          </p>
        </div>

        {/* Radial SVG Progress Gauge */}
        <div className="my-4 flex flex-col items-center justify-center border border-[#22201C] bg-[#000000]/70 py-4">
          <div className="relative flex h-28 w-28 items-center justify-center">
            <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90" aria-hidden="true">
              <defs>
                <linearGradient id="inspector-gold-arc" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#D4A24C" />
                  <stop offset="55%" stopColor="#F5A642" />
                  <stop offset="100%" stopColor="#FFD07B" />
                </linearGradient>
              </defs>
              <circle
                cx="70"
                cy="70"
                r={radius + 7}
                fill="none"
                stroke="#22201C"
                strokeWidth="1"
                strokeDasharray="2 4"
              />
              <circle
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke="#181612"
                strokeWidth="7"
              />
              <circle
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke="url(#inspector-gold-arc)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                style={{ transition: 'stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1)' }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
              <span className="font-mono-tabular text-xl font-bold leading-none text-[#FFD07B]">
                {node.gaugePercent}%
              </span>
              <span className="font-mono-tabular mt-1 max-w-[74px] text-[7.5px] uppercase leading-tight tracking-[0.08em] text-[#8F703B]">
                {node.gaugeLabel}
              </span>
            </div>
          </div>
          <p className="mt-2 px-3 text-center font-mono-tabular text-[10px] text-[#9A968E]">
            {node.gaugeSubtext}
          </p>
        </div>

        {/* 2x2 Chamfered Metric Grid */}
        <div className="grid grid-cols-2 gap-2.5">
          {node.metrics.map((tile) => (
            <div key={tile.label} className="hud-card px-3 py-2.5">
              <div className="font-mono-tabular truncate text-[9px] uppercase tracking-wider text-[#8F703B]">
                {tile.label}
              </div>
              <div
                className="font-mono-tabular mt-0.5 truncate text-xs font-semibold"
                style={{ color: TONE_COLOR_MAP[tile.tone ?? 'default'] }}
              >
                {tile.value}
              </div>
            </div>
          ))}
        </div>

        {/* Concise Operational Insight */}
        <div className="mt-4 border-t border-[#22201C] pt-3">
          <div className="font-mono-tabular text-[9px] uppercase tracking-[0.18em] text-[#8F703B]">
            Engine Telemetry Note
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-[#9A968E]">{node.summary}</p>
        </div>
      </div>

      {/* Contextual Actions */}
      <div className="mt-4 space-y-2 border-t border-[#22201C] pt-3.5">
        <div className="flex flex-wrap gap-2">
          <Link
            to={node.primaryRoute.to}
            className="chamfer-sm gold-btn flex flex-1 items-center justify-center gap-1.5 px-3.5 py-2 text-[11px] uppercase tracking-[0.14em]"
          >
            <span>{node.primaryRoute.label}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>

          {node.secondaryRoute && (
            <Link
              to={node.secondaryRoute.to}
              className="chamfer-sm obsidian-btn flex items-center justify-center gap-1.5 px-3 py-2 text-[11px] uppercase tracking-[0.12em]"
            >
              <GitBranch className="h-3 w-3 text-[#D4A24C]" />
              <span>{node.secondaryRoute.label}</span>
            </Link>
          )}
        </div>

        {/* Live Shift / Azure PG Operations when active */}
        {(runningShift || mainEngine?.postgresConnected) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {runningShift && (
              <button
                type="button"
                disabled={stopping || runningShift.status === 'pausing'}
                onClick={() => onStopSafely(runningShift.id)}
                className="chamfer-sm flex flex-1 items-center justify-center gap-1.5 border border-[#E05A5A] bg-[#E05A5A]/10 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#E05A5A] hover:bg-[#E05A5A]/20 disabled:opacity-50"
              >
                <PauseOctagon className="h-3.5 w-3.5" />
                {runningShift.status === 'pausing' ? 'Stopping…' : 'Stop safely'}
              </button>
            )}
            {mainEngine?.postgresConnected && (
              <>
                <button
                  type="button"
                  disabled={migrating}
                  onClick={onRunMigrations}
                  className="chamfer-sm obsidian-btn flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-wider"
                >
                  <RefreshCw className={`h-3 w-3 ${migrating ? 'animate-spin' : ''}`} />
                  {migrating ? 'Syncing…' : 'Sync Migrations'}
                </button>
                {mainEngine.activeMainJob && (
                  <a
                    href={`/api/engine/proof?jobId=${encodeURIComponent(mainEngine.activeMainJob.id)}&format=markdown`}
                    className="chamfer-sm obsidian-btn flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] uppercase tracking-wider"
                  >
                    <Download className="h-3 w-3 text-[#D4A24C]" />
                    6h Proof
                  </a>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
