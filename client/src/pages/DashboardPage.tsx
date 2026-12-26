import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitPullRequest,
  Moon,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { StatePanel } from '../components/ui/StatePanel';
import {
  buildDashboardTopology,
  type DashboardNodeId,
  type IntegrationSummary,
  type MainEngineSummary,
  type PullRequestSummary,
  type RepositorySummary,
  type ShiftSummary,
  type WorkerRecord,
} from '../components/dashboard/types';
import { TopologyCanvas } from '../components/dashboard/TopologyCanvas';
import { InspectorDrawer } from '../components/dashboard/InspectorDrawer';
import { TelemetryDock } from '../components/dashboard/TelemetryDock';

export const DashboardPage: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [shifts, setShifts] = useState<ShiftSummary[]>([]);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [repositories, setRepositories] = useState<RepositorySummary[]>([]);
  const [pullRequests, setPullRequests] = useState<PullRequestSummary[]>([]);
  const [mainEngine, setMainEngine] = useState<MainEngineSummary | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationSummary | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<DashboardNodeId>('core');
  const [filterQuery, setFilterQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [migrating, setMigrating] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [shiftsRes, reposRes, prsRes, engineRes, integrationsRes] = await Promise.all([
        apiRequest<{ shifts: ShiftSummary[]; workers: WorkerRecord[] }>('/api/shifts'),
        apiRequest<{ repositories: RepositorySummary[] }>('/api/repositories'),
        apiRequest<{ pullRequests: PullRequestSummary[] }>('/api/pull-requests'),
        apiRequest<{ engine: MainEngineSummary }>('/api/engine/status').catch(() => null),
        apiRequest<IntegrationSummary>('/api/integrations').catch(() => null),
      ]);
      setShifts(shiftsRes.shifts);
      setWorkers(shiftsRes.workers);
      setRepositories(reposRes.repositories);
      setPullRequests(prsRes.pullRequests);
      setMainEngine(engineRes?.engine ?? null);
      setIntegrations(integrationsRes ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const topology = useMemo(
    () =>
      buildDashboardTopology({
        githubUsername: user?.githubUsername ?? null,
        shifts,
        workers,
        repositories,
        pullRequests,
        mainEngine,
        integrations,
      }),
    [user?.githubUsername, shifts, workers, repositories, pullRequests, mainEngine, integrations],
  );

  const selectedNode =
    topology.nodes.find((n) => n.id === selectedNodeId) ?? topology.nodes[0];

  const handleStopSafely = async (shiftId: string) => {
    setStopping(true);
    try {
      await apiRequest(`/api/shifts/${shiftId}/stop-safely`, { method: 'POST', body: '{}' });
      await loadDashboard();
      await refreshSession();
    } finally {
      setStopping(false);
    }
  };

  const handleRunMainMigrations = async () => {
    setMigrating(true);
    setError(null);
    try {
      const res = await apiRequest<{ engine: MainEngineSummary }>('/api/engine/migrate', {
        method: 'POST',
        body: '{}',
      });
      setMainEngine(res.engine);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Migration failed.');
    } finally {
      setMigrating(false);
    }
  };

  const { activeShift, latestShift, prReadyCount } = topology;

  return (
    <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
      {/* Top Floating Developer Header Dock */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3 border border-[#22201C] bg-[#09090B]/88 px-4 py-3 backdrop-blur-md">
        <div className="min-w-0">
          <h1 className="font-display text-lg tracking-[0.14em] text-[#F5F2EB] sm:text-xl">
            Developer Dashboard
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="obsidian-btn flex items-center gap-1.5 px-2.5 py-1.5 font-mono-tabular text-[11px] uppercase tracking-[0.12em]"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#D4A24C] ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            to="/prescan"
            className="obsidian-btn px-3 py-1.5 text-xs uppercase tracking-[0.14em]"
          >
            Pre-scan
          </Link>
          <Link
            to="/setup"
            className="obsidian-btn px-3 py-1.5 text-xs uppercase tracking-[0.14em]"
          >
            Setup Wizard
          </Link>
          <Link
            to="/night-shifts/new"
            className="chamfer-sm gold-btn flex items-center gap-1.5 px-3.5 py-1.5 text-xs uppercase tracking-[0.14em]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Shift
          </Link>
        </div>
      </div>

      <StatePanel loading={loading} error={error} onRetry={loadDashboard}>
        {/* Calm 8AM / 3AM Shift Headline Strip */}
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2 border border-[#22201C] bg-[#09090B]/90 px-4 py-2">
          <div className="flex items-center gap-3">
            {activeShift || mainEngine?.activeMainJob?.status === 'running' ? (
              <Activity className="h-4 w-4 text-[#F5A642]" />
            ) : latestShift?.taskCounts.needsYou ? (
              <AlertTriangle className="h-4 w-4 text-[#F5A642]" />
            ) : latestShift ? (
              <CheckCircle2 className="h-4 w-4 text-[#34D399]" />
            ) : (
              <Moon className="h-4 w-4 text-[#D4A24C]" />
            )}
            <div className="text-xs">
              <span className="font-mono-tabular uppercase tracking-[0.14em] text-[#FFD07B]">
                {activeShift
                  ? `Active Night Shift · ${activeShift.repoFullName} (${activeShift.branch})`
                  : mainEngine?.activeMainJob
                    ? `Main Engine Job #${mainEngine.activeMainJob.id} · ${mainEngine.activeMainJob.repo}`
                    : latestShift
                      ? `Latest Shift (${latestShift.status}) · ${latestShift.repoFullName}`
                      : repositories.length === 0
                        ? 'Idle · Complete Setup Wizard to register your target repository'
                        : 'Idle · Repository armed for Pre-scan and overnight cleanup'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {prReadyCount > 0 && (
              <Link
                to="/pull-requests"
                className="chamfer-sm gold-btn flex items-center gap-1.5 px-3.5 py-1.5 text-[11px] uppercase tracking-[0.14em]"
              >
                <GitPullRequest className="h-3.5 w-3.5" />
                Review PRs ({prReadyCount})
              </Link>
            )}
            {activeShift && (
              <Link
                to={`/night-shifts/${activeShift.id}`}
                className="chamfer-sm obsidian-btn flex items-center gap-1.5 px-3.5 py-1.5 text-[11px] uppercase tracking-[0.12em]"
              >
                Live Telemetry <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>

        {/* Core Mission-Control Workspace: Unified Spatial Constellation + Floating Inspector Drawer */}
        <div className="grid grid-cols-1 items-stretch gap-5 xl:grid-cols-[minmax(0,1fr)_350px]">
          <TopologyCanvas
            nodes={topology.nodes}
            selectedId={selectedNode.id}
            onSelectNode={setSelectedNodeId}
            filterQuery={filterQuery}
          />

          <InspectorDrawer
            node={selectedNode}
            runningShift={activeShift}
            mainEngine={mainEngine}
            stopping={stopping}
            migrating={migrating}
            onStopSafely={handleStopSafely}
            onRunMigrations={handleRunMainMigrations}
          />
        </div>

        {/* Bottom Command & Quick Navigation Dock */}
        <TelemetryDock
          filterQuery={filterQuery}
          onFilterChange={setFilterQuery}
          onSelectNode={setSelectedNodeId}
        />
      </StatePanel>
    </div>
  );
};
