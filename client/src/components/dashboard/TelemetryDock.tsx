import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Command, Search } from 'lucide-react';
import type { DashboardNodeId } from './types';

interface TelemetryDockProps {
  filterQuery: string;
  onFilterChange: (q: string) => void;
  onSelectNode: (id: DashboardNodeId) => void;
}

const ROUTE_JUMPS: Array<{ keyword: string; label: string; to: string }> = [
  { keyword: 'repo', label: 'Repos', to: '/repositories' },
  { keyword: 'live', label: 'Night Shifts', to: '/night-shifts' },
  { keyword: 'pr', label: 'PRs', to: '/pull-requests' },
  { keyword: 'report', label: 'Reports', to: '/reports' },
  { keyword: 'dev', label: 'Dev Mode', to: '/developer-mode' },
];

export const TelemetryDock: React.FC<TelemetryDockProps> = ({
  filterQuery,
  onFilterChange,
  onSelectNode,
}) => {
  const navigate = useNavigate();

  const handleCommandSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = filterQuery.trim().toLowerCase();
    if (!q) return;

    const matchedRoute = ROUTE_JUMPS.find((r) => q.includes(r.keyword));
    if (matchedRoute) {
      navigate(matchedRoute.to);
      return;
    }
    if (q.includes('sonar')) onSelectNode('sonarqube');
    else if (q.includes('omega')) onSelectNode('omega');
    else if (q.includes('tirion') || q.includes('worker')) onSelectNode('tirion');
    else if (q.includes('git')) onSelectNode('github');
    else if (q.includes('guard') || q.includes('model')) onSelectNode('guardrails');
    else onSelectNode('core');
  };

  return (
    <section
      aria-label="Developer command bar and quick navigation"
      className="hud-panel chamfer-sm mt-3.5 flex flex-wrap items-center justify-between gap-3 border-[#3F3421] bg-[#09090B]/92 px-4 py-2.5"
    >
      <form onSubmit={handleCommandSubmit} className="relative min-w-[240px] flex-1 sm:max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8F703B]" />
        <input
          type="text"
          value={filterQuery}
          onChange={(e) => onFilterChange(e.target.value)}
          aria-label="Filter telemetry nodes or jump"
          placeholder="Filter node, branch, or jump (sonar, omega)..."
          className="w-full border border-[#22201C] bg-[#000000]/85 py-1.5 pl-8 pr-8 font-mono-tabular text-xs text-[#F5F2EB] placeholder:text-[#9A968E]/70 focus:border-[#D4A24C] focus:outline-none"
        />
        <Command className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[#8F703B]" />
      </form>

      <div className="flex flex-wrap items-center gap-1.5">
        {ROUTE_JUMPS.map((r) => (
          <Link
            key={r.to}
            to={r.to}
            className="chamfer-sm border border-[#22201C] bg-[#000000]/75 px-3 py-1.5 font-mono-tabular text-[10px] uppercase tracking-wider text-[#9A968E] transition-colors hover:border-[#D4A24C] hover:text-[#FFD07B]"
          >
            {r.label}
          </Link>
        ))}
      </div>
    </section>
  );
};
