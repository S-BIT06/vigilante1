import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Cpu, GitBranch, GitPullRequest, ShieldCheck, Terminal, Wifi } from 'lucide-react';
import type { DashboardNodeId, NodeHealthTone, TelemetryNode } from './types';

interface TopologyCanvasProps {
  nodes: TelemetryNode[];
  selectedId: DashboardNodeId;
  onSelectNode: (id: DashboardNodeId) => void;
  filterQuery: string;
}

const NODE_POSITIONS: Record<Exclude<DashboardNodeId, 'core'>, { x: number; y: number }> = {
  github: { x: 50, y: 24 },
  sonarqube: { x: 70, y: 34 },
  omega: { x: 70, y: 66 },
  tirion: { x: 50, y: 76 },
  prs: { x: 30, y: 66 },
  guardrails: { x: 30, y: 34 },
};

/**
 * Outer sub-branch satellite coordinates radiating organically from each primary
 * Constellation star—merging the Constellation hub & Fan-Out branches into one view.
 */
const BRANCH_SATELLITE_COORDS: Record<
  Exclude<DashboardNodeId, 'core'>,
  Array<{ x: number; y: number }>
> = {
  github: [
    { x: 34, y: 9 },
    { x: 66, y: 9 },
  ],
  sonarqube: [
    { x: 89, y: 17 },
    { x: 89, y: 39 },
  ],
  omega: [
    { x: 89, y: 61 },
    { x: 89, y: 83 },
  ],
  tirion: [
    { x: 34, y: 91 },
    { x: 66, y: 91 },
  ],
  prs: [
    { x: 11, y: 83 },
    { x: 11, y: 61 },
  ],
  guardrails: [
    { x: 11, y: 39 },
    { x: 11, y: 17 },
  ],
};

function toneColors(tone: NodeHealthTone): {
  stroke: string;
  glow: string;
  dot: string;
  badgeText: string;
  border: string;
} {
  switch (tone) {
    case 'live':
      return {
        stroke: '#FFD07B',
        glow: 'rgba(255, 208, 123, 0.34)',
        dot: '#F5A642',
        badgeText: '#FFD07B',
        border: '#D4A24C',
      };
    case 'ready':
      return {
        stroke: '#D4A24C',
        glow: 'rgba(212, 162, 76, 0.22)',
        dot: '#34D399',
        badgeText: '#34D399',
        border: '#3F3421',
      };
    case 'warn':
      return {
        stroke: '#E05A5A',
        glow: 'rgba(224, 90, 90, 0.24)',
        dot: '#E05A5A',
        badgeText: '#E05A5A',
        border: '#E05A5A',
      };
    default:
      return {
        stroke: '#8F703B',
        glow: 'rgba(143, 112, 59, 0.14)',
        dot: '#9A968E',
        badgeText: '#9A968E',
        border: '#22201C',
      };
  }
}

function NodeIcon({ id, className }: { id: DashboardNodeId; className?: string }) {
  switch (id) {
    case 'github':
      return <GitBranch className={className} />;
    case 'sonarqube':
      return <ShieldCheck className={className} />;
    case 'omega':
      return <Wifi className={className} />;
    case 'tirion':
      return <Terminal className={className} />;
    case 'prs':
      return <GitPullRequest className={className} />;
    case 'guardrails':
      return <ShieldCheck className={className} />;
    default:
      return <Cpu className={className} />;
  }
}

export const TopologyCanvas: React.FC<TopologyCanvasProps> = ({
  nodes,
  selectedId,
  onSelectNode,
  filterQuery,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const coreNode = nodes.find((n) => n.id === 'core') ?? nodes[0];
  const outerNodes = nodes.filter((n) => n.id !== 'core');

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const nodeMatchesFilter = (node: TelemetryNode) => {
    if (!normalizedQuery) return true;
    return (
      node.title.toLowerCase().includes(normalizedQuery) ||
      node.subtitle.toLowerCase().includes(normalizedQuery) ||
      node.code.toLowerCase().includes(normalizedQuery) ||
      node.summary.toLowerCase().includes(normalizedQuery) ||
      node.branches.some(
        (b) =>
          b.label.toLowerCase().includes(normalizedQuery) ||
          b.value.toLowerCase().includes(normalizedQuery) ||
          b.leaves.some(
            (l) =>
              l.label.toLowerCase().includes(normalizedQuery) ||
              l.value.toLowerCase().includes(normalizedQuery),
          ),
      )
    );
  };

  return (
    <div className="hud-panel chamfer-box relative flex flex-col overflow-hidden border-[#22201C] bg-[#09090B]/85">
      {/* Top Canvas Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22201C] bg-[#000000]/75 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full bg-[#F5A642]" />
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.2em] text-[#D4A24C]">
            Neural Telemetry Constellation
          </span>
        </div>

        {/* Compact Telemetry Legend */}
        <div className="flex flex-wrap items-center gap-4 font-mono-tabular text-[10px] uppercase tracking-wider text-[#9A968E]">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#F5A642]" /> Live Pulse
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#34D399]" /> Verified Ready
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#E05A5A]" /> Needs Attention
          </span>
        </div>
      </div>

      {/* Expanded Unified Spatial Stage (Constellation + Multi-Branch Satellites) */}
      <div className="relative overflow-x-auto bg-[#000000]/40">
        {/* Soft amber orbital glow behind Core */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-25"
          style={{
            backgroundImage:
              'radial-gradient(circle at 50% 50%, rgba(212, 162, 76, 0.2), transparent 62%)',
          }}
        />

        <div className="relative mx-auto flex min-h-[540px] min-w-[780px] items-center justify-center p-4">
          {/* SVG Rings, Primary Hub->Star Filaments, and Star->Branch Satellites */}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <defs>
              <radialGradient id="core-gold-orb" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FFD07B" stopOpacity="0.45" />
                <stop offset="55%" stopColor="#D4A24C" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0" />
              </radialGradient>
            </defs>

            <circle cx="50" cy="50" r="19" fill="url(#core-gold-orb)" />
            <circle
              cx="50"
              cy="50"
              r="18"
              fill="none"
              stroke="#3F3421"
              strokeWidth="0.2"
              strokeDasharray="1 1.4"
            />
            <circle
              cx="50"
              cy="50"
              r="29"
              fill="none"
              stroke="#22201C"
              strokeWidth="0.22"
            />
            <circle
              cx="50"
              cy="50"
              r="42"
              fill="none"
              stroke="#22201C"
              strokeOpacity="0.65"
              strokeWidth="0.18"
              strokeDasharray="0.8 1.8"
            />

            {outerNodes.map((node) => {
              const starId = node.id as Exclude<DashboardNodeId, 'core'>;
              const pos = NODE_POSITIONS[starId];
              const isSelected = selectedId === node.id;
              const colors = toneColors(node.tone);
              const ctrlX = (50 + pos.x) / 2 + (pos.y > 50 ? -3.5 : 3.5);
              const ctrlY = (50 + pos.y) / 2 + (pos.x > 50 ? 3.5 : -3.5);
              const primaryPath = `M 50 50 Q ${ctrlX} ${ctrlY} ${pos.x} ${pos.y}`;
              const satCoords = BRANCH_SATELLITE_COORDS[starId] ?? [];

              return (
                <g key={node.id}>
                  {/* Core -> Primary Constellation Star Filament */}
                  <path
                    d={primaryPath}
                    fill="none"
                    stroke={isSelected ? '#FFD07B' : colors.stroke}
                    strokeOpacity={isSelected ? 0.92 : 0.44}
                    strokeWidth={isSelected ? 0.5 : 0.26}
                  />
                  {!prefersReducedMotion && (
                    <circle r={isSelected ? '0.85' : '0.55'} fill="#FFD07B">
                      <animateMotion
                        dur={isSelected ? '2.1s' : '3.8s'}
                        repeatCount="indefinite"
                        path={primaryPath}
                      />
                    </circle>
                  )}

                  {/* Star -> Merged Fan-Out Branch Satellites */}
                  {node.branches.slice(0, 2).map((branch, idx) => {
                    const target = satCoords[idx];
                    if (!target) return null;
                    const midX = (pos.x + target.x) / 2;
                    const branchPath = `M ${pos.x} ${pos.y} C ${midX} ${pos.y}, ${midX} ${target.y}, ${target.x} ${target.y}`;
                    const bColors = toneColors(branch.tone);
                    return (
                      <g key={branch.id}>
                        <path
                          d={branchPath}
                          fill="none"
                          stroke={isSelected ? '#FFD07B' : bColors.stroke}
                          strokeOpacity={isSelected ? 0.85 : 0.36}
                          strokeWidth={isSelected ? 0.38 : 0.22}
                        />
                        {!prefersReducedMotion && isSelected && (
                          <circle r="0.6" fill="#FFD07B">
                            <animateMotion
                              dur="1.8s"
                              repeatCount="indefinite"
                              path={branchPath}
                            />
                          </circle>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>

          {/* Core Central Orb Button */}
          <motion.button
            type="button"
            onClick={() => onSelectNode('core')}
            whileHover={prefersReducedMotion ? undefined : { scale: 1.04 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
            className={`relative z-20 flex h-24 w-24 flex-col items-center justify-center rounded-full border bg-[#09090B]/95 p-2.5 text-center transition-all sm:h-28 sm:w-28 ${
              selectedId === 'core'
                ? 'border-[#FFD07B] shadow-[0_0_32px_rgba(255,208,123,0.28)]'
                : 'border-[#D4A24C]/70 hover:border-[#FFD07B]'
            } ${!nodeMatchesFilter(coreNode) ? 'opacity-35' : ''}`}
          >
            <span className="font-mono-tabular text-[9px] uppercase tracking-[0.16em] text-[#D4A24C]">
              {coreNode.gaugePercent}%
            </span>
            <span className="font-display mt-0.5 text-[10px] font-bold tracking-[0.14em] text-[#FFD07B] sm:text-xs">
              VIGILANTE
            </span>
            <span className="mt-0.5 max-w-[92px] truncate font-mono-tabular text-[8.5px] text-[#9A968E]">
              {coreNode.statusLabel}
            </span>
          </motion.button>

          {/* 6 Primary Constellation Stars + Their Fan-Out Branch Satellites */}
          {outerNodes.map((node) => {
            const starId = node.id as Exclude<DashboardNodeId, 'core'>;
            const pos = NODE_POSITIONS[starId];
            const satCoords = BRANCH_SATELLITE_COORDS[starId] ?? [];
            const isSelected = selectedId === node.id;
            const colors = toneColors(node.tone);
            const dimmed = !nodeMatchesFilter(node);

            return (
              <React.Fragment key={node.id}>
                {/* Primary Constellation Star */}
                <div
                  style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                  className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
                >
                  <motion.button
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    whileHover={prefersReducedMotion ? undefined : { scale: 1.03 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                    style={{
                      borderColor: isSelected ? '#FFD07B' : colors.border,
                      boxShadow: isSelected ? `0 0 24px ${colors.glow}` : undefined,
                    }}
                    className={`chamfer-sm flex w-[166px] items-center gap-2 border bg-[#111113]/95 px-2.5 py-1.5 text-left backdrop-blur-md transition-all hover:border-[#FFD07B] ${
                      dimmed ? 'opacity-30' : 'opacity-100'
                    }`}
                  >
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center border border-[#3F3421] bg-[#000000]"
                      style={{ color: colors.stroke }}
                    >
                      <NodeIcon id={node.id} className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-heading text-[11px] font-semibold text-[#F5F2EB]">
                        {node.title}
                      </span>
                      <span
                        className="font-mono-tabular block truncate text-[8.5px] uppercase tracking-[0.06em]"
                        style={{ color: colors.badgeText }}
                      >
                        {node.statusLabel}
                      </span>
                    </span>
                  </motion.button>
                </div>

                {/* Merged Fan-Out Branch Satellites */}
                {node.branches.slice(0, 2).map((branch, idx) => {
                  const satPos = satCoords[idx];
                  if (!satPos) return null;
                  const bColors = toneColors(branch.tone);
                  const leafText = branch.leaves[0]
                    ? `${branch.leaves[0].label}: ${branch.leaves[0].value}`
                    : branch.detail;

                  return (
                    <div
                      key={branch.id}
                      style={{ left: `${satPos.x}%`, top: `${satPos.y}%` }}
                      className="absolute z-10 -translate-x-1/2 -translate-y-1/2"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectNode(node.id)}
                        style={{
                          borderColor: isSelected ? '#D4A24C' : bColors.border,
                        }}
                        className={`chamfer-sm w-[134px] border bg-[#09090B]/92 px-2.5 py-1.5 text-left backdrop-blur-sm transition-all hover:border-[#FFD07B] ${
                          dimmed ? 'opacity-25' : isSelected ? 'opacity-100' : 'opacity-90'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: bColors.dot }}
                          />
                          <span className="font-mono-tabular truncate text-[8px] uppercase tracking-[0.12em] text-[#8F703B]">
                            {branch.label}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-heading text-[10px] font-semibold text-[#F5F2EB]">
                          {branch.value}
                        </div>
                        <div className="truncate font-mono-tabular text-[8px] text-[#9A968E]">
                          {leafText}
                        </div>
                      </button>
                    </div>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};
