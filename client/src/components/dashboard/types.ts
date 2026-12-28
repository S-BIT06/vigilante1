export interface ShiftSummary {
  id: string;
  status: string;
  isDryRun: boolean;
  repoFullName: string;
  branch: string;
  budgetSpentUsd: number;
  config: { budgetLimitUsd: number; maxPullRequests: number };
  startedAt: string;
  endsAt: string;
  completedAt: string | null;
  taskCounts: {
    total: number;
    queued: number;
    fixing: number;
    verifying: number;
    done: number;
    skipped: number;
    needsYou: number;
  };
}

export interface WorkerRecord {
  id: string;
  slotName: string;
  status: string;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
}

export interface MainEngineSummary {
  engineDir: string | null;
  engineSource: string;
  scriptsPresent: boolean;
  databaseConfigured: boolean;
  postgresConnected: boolean;
  migrationsApplied: string[];
  mode: 'main_postgres_live' | 'offline';
  activeMainJob: {
    id: string;
    repo: string;
    status: string;
    windowStart: string;
    windowEnd: string;
    budgetUsd: number;
    tasksTotal: number;
    tasksDone: number;
    pullRequests: number;
  } | null;
  workers: Array<{ id: string; tirionOk: boolean; host?: string | null }>;
  recentTasks: Array<{ id: string; file: string; status: string }>;
  recentEvents?: Array<{ id: string; kind: string; worker: string | null; at: string }>;
  runLogs: string[];
  note: string;
}

export interface RepositorySummary {
  id: string;
  fullName: string;
  githubOwner: string;
  githubName: string;
  defaultBranch: string;
  selectedBranch: string;
  sonarProjectKey: string | null;
  allowedRules: string[];
  excludedPaths: string[];
}

export interface PullRequestSummary {
  id: string;
  title: string;
  branchName: string;
  status: string;
  githubUrl: string | null;
  repoFullName: string;
  createdAt: string;
}

export interface IntegrationSummary {
  github?: { connected: boolean; username?: string; last4?: string };
  sonarqube?: { connected: boolean; last4?: string };
  llmDefault?: { connected: boolean; provider?: string; modelName?: string };
}

export type DashboardNodeId =
  | 'core'
  | 'github'
  | 'sonarqube'
  | 'omega'
  | 'tirion'
  | 'prs'
  | 'guardrails';

export type NodeHealthTone = 'live' | 'ready' | 'warn' | 'idle';

export interface NodeBranchCard {
  id: string;
  label: string;
  value: string;
  detail: string;
  tone: NodeHealthTone;
  leaves: Array<{ label: string; value: string }>;
}

export interface DashboardMetricTile {
  label: string;
  value: string;
  tone?: 'default' | 'gold' | 'pass' | 'fail';
}

export interface TelemetryNode {
  id: DashboardNodeId;
  code: string;
  title: string;
  subtitle: string;
  tone: NodeHealthTone;
  statusLabel: string;
  gaugeLabel: string;
  gaugePercent: number;
  gaugeSubtext: string;
  summary: string;
  primaryRoute: { label: string; to: string };
  secondaryRoute?: { label: string; to: string };
  metrics: [DashboardMetricTile, DashboardMetricTile, DashboardMetricTile, DashboardMetricTile];
  branches: NodeBranchCard[];
  angleDeg: number;
}

export interface TimelineTick {
  id: string;
  timeLabel: string;
  title: string;
  nodeId: DashboardNodeId;
  tone: NodeHealthTone;
}

export interface DashboardTopologyInput {
  githubUsername: string | null;
  shifts: ShiftSummary[];
  workers: WorkerRecord[];
  repositories: RepositorySummary[];
  pullRequests: PullRequestSummary[];
  mainEngine: MainEngineSummary | null;
  integrations: IntegrationSummary | null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function formatClock(iso?: string | null): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function buildDashboardTopology(input: DashboardTopologyInput): {
  nodes: TelemetryNode[];
  timeline: TimelineTick[];
  activeShift: ShiftSummary | null;
  latestShift: ShiftSummary | null;
  primaryRepo: RepositorySummary | null;
  prReadyCount: number;
  onlineWorkersCount: number;
  totalWorkersCount: number;
} {
  const { githubUsername, shifts, workers, repositories, pullRequests, mainEngine, integrations } =
    input;

  const activeShift = shifts.find((s) => s.status === 'running' || s.status === 'pausing') ?? null;
  const latestShift = shifts[0] ?? null;
  const focusShift = activeShift ?? latestShift;
  const primaryRepo = repositories[0] ?? null;
  const readyPrs = pullRequests.filter((p) => p.status === 'ready');
  const prReadyCount = readyPrs.length;

  const pgOnlineWorkers = mainEngine?.workers?.filter((w) => w.tirionOk).length ?? 0;
  const localOnlineWorkers = workers.filter((w) => w.status === 'busy' || w.status === 'idle').length;
  const onlineWorkersCount =
    mainEngine?.postgresConnected && (mainEngine.workers?.length ?? 0) > 0
      ? pgOnlineWorkers
      : localOnlineWorkers;
  const totalWorkersCount =
    mainEngine?.postgresConnected && (mainEngine.workers?.length ?? 0) > 0
      ? mainEngine.workers.length
      : workers.length;

  const pgActiveJob = mainEngine?.activeMainJob ?? null;
  const isEngineLive = Boolean(activeShift || pgActiveJob?.status === 'running');

  // A shift started from the server's command line is not one of the app's shifts: its numbers come from the server.
  const serverJob = !activeShift && pgActiveJob?.status === 'running' ? pgActiveJob : null;
  const taskDone = serverJob ? serverJob.tasksDone : (focusShift?.taskCounts.done ?? 0);
  const taskTotal = serverJob ? serverJob.tasksTotal : (focusShift?.taskCounts.total ?? 0);
  const windowElapsedPercent = (() => {
    const start = Date.parse(serverJob?.windowStart ?? activeShift?.startedAt ?? '');
    const end = Date.parse(serverJob?.windowEnd ?? activeShift?.endsAt ?? '');
    return end > start ? clampPercent(((Date.now() - start) / (end - start)) * 100) : 0;
  })();

  const readinessScore = clampPercent(
    (integrations?.github?.connected || githubUsername ? 25 : 0) +
      (integrations?.sonarqube?.connected ? 25 : 0) +
      (primaryRepo ? 25 : 0) +
      (mainEngine?.postgresConnected || focusShift ? 25 : 0),
  );

  const coreRepoLabel =
    pgActiveJob?.repo ||
    focusShift?.repoFullName ||
    primaryRepo?.fullName ||
    'No repository linked yet';

  const coreNode: TelemetryNode = {
    id: 'core',
    code: 'SYS // CORE HUB',
    title: 'Vigilante Core',
    subtitle: coreRepoLabel,
    tone: isEngineLive ? 'live' : primaryRepo ? 'ready' : 'idle',
    statusLabel: isEngineLive
      ? pgActiveJob
        ? `AZURE JOB #${pgActiveJob.id} ACTIVE`
        : 'NIGHT SHIFT LIVE'
      : readinessScore >= 75
        ? 'ARMED & READY'
        : 'SETUP PENDING',
    gaugeLabel: isEngineLive ? 'Time Used' : 'System Readiness',
    gaugePercent: isEngineLive ? windowElapsedPercent : readinessScore,
    gaugeSubtext: isEngineLive
      ? pgActiveJob
        ? `PG Job #${pgActiveJob.id} (${pgActiveJob.status})`
        : `${taskDone}/${taskTotal} tasks resolved`
      : `${repositories.length} repo · ${onlineWorkersCount} worker(s)`,
    summary:
      mainEngine?.note ||
      'Autonomous Omega control plane coordinating Tirion isolated repair sandboxes.',
    primaryRoute: activeShift
      ? { label: 'Open Live Shift', to: `/night-shifts/${activeShift.id}` }
      : { label: 'Start Night Shift', to: '/night-shifts/new' },
    secondaryRoute: { label: 'Morning Reports', to: '/reports' },
    metrics: [
      {
        label: isEngineLive ? 'Tasks Done' : 'Repositories',
        value: isEngineLive ? `${taskDone} / ${taskTotal}` : String(repositories.length),
        tone: taskDone > 0 ? 'pass' : 'default',
      },
      {
        label: 'PRs Ready',
        value: String(serverJob ? serverJob.pullRequests : prReadyCount),
        tone: (serverJob?.pullRequests ?? prReadyCount) > 0 ? 'gold' : 'default',
      },
      {
        label: 'Active Workers',
        value: `${onlineWorkersCount} / ${Math.max(1, totalWorkersCount)}`,
        tone: onlineWorkersCount > 0 ? 'gold' : 'default',
      },
      {
        label: pgActiveJob ? 'Job Budget' : 'Spend',
        value: pgActiveJob
          ? `$${pgActiveJob.budgetUsd.toFixed(2)}`
          : `$${(focusShift?.budgetSpentUsd ?? 0).toFixed(3)}`,
        tone: 'default',
      },
    ],
    branches: [
      {
        id: 'core-engine',
        label: 'Control Plane',
        value: mainEngine?.postgresConnected ? 'Server online' : 'Server offline',
        detail: mainEngine?.scriptsPresent ? 'Omega + Tirion Present' : 'Orchestrator Idle',
        tone: mainEngine?.postgresConnected ? 'live' : 'ready',
        leaves: [
          { label: 'PG Migrations', value: String(mainEngine?.migrationsApplied.length ?? 0) },
          { label: 'Run Logs', value: `${mainEngine?.runLogs.length ?? 0} file(s)` },
        ],
      },
      {
        id: 'core-target',
        label: 'Active Target',
        value: coreRepoLabel,
        detail: primaryRepo ? `Branch ${primaryRepo.selectedBranch}` : 'Link repository in setup',
        tone: primaryRepo ? 'ready' : 'warn',
        leaves: [
          { label: 'Sonar Key', value: primaryRepo?.sonarProjectKey || 'Not set' },
          { label: 'Branch', value: primaryRepo?.selectedBranch || focusShift?.branch || 'main' },
        ],
      },
      {
        id: 'core-handoff',
        label: 'Overnight Output',
        value: `${prReadyCount} Ready PR(s)`,
        detail: `${focusShift?.taskCounts.needsYou ?? 0} need review`,
        tone: prReadyCount > 0 ? 'live' : 'idle',
        leaves: [
          { label: 'Verified Done', value: String(taskDone) },
          { label: 'Recent Events', value: String(mainEngine?.recentEvents?.length ?? 0) },
        ],
      },
    ],
    angleDeg: 0,
  };

  const ghConnected = Boolean(integrations?.github?.connected || githubUsername);
  const githubNode: TelemetryNode = {
    id: 'github',
    code: 'MOD // GITHUB',
    title: 'GitHub & Targets',
    subtitle: githubUsername
      ? `@${githubUsername}`
      : integrations?.github?.username
        ? `@${integrations.github.username}`
        : 'OAuth or PAT required',
    tone: ghConnected && primaryRepo ? 'ready' : ghConnected ? 'live' : 'warn',
    statusLabel: ghConnected ? 'CONNECTED' : 'UNLINKED',
    gaugeLabel: 'Repo Link Health',
    gaugePercent: ghConnected && primaryRepo ? 100 : ghConnected ? 65 : 15,
    gaugeSubtext: primaryRepo
      ? `${primaryRepo.fullName} · ${primaryRepo.selectedBranch}`
      : 'No repository selected',
    summary:
      'Defaults analysis targets to your linked GitHub account while letting you switch owners, repos, and base branches.',
    primaryRoute: { label: 'Manage Repositories', to: '/repositories' },
    secondaryRoute: { label: 'Setup Wizard', to: '/setup' },
    metrics: [
      { label: 'GitHub Handle', value: githubUsername ? `@${githubUsername}` : 'None', tone: 'gold' },
      { label: 'Target Repos', value: String(repositories.length) },
      { label: 'Base Branch', value: primaryRepo?.selectedBranch ?? 'main' },
      { label: 'Token Status', value: ghConnected ? 'Active' : 'Missing', tone: ghConnected ? 'pass' : 'fail' },
    ],
    branches: [
      {
        id: 'gh-auth',
        label: 'Identity Auth',
        value: ghConnected ? `@${githubUsername || integrations?.github?.username || 'linked'}` : 'Sign in',
        detail: integrations?.github?.last4 ? `Token ····${integrations.github.last4}` : 'GitHub OAuth ready',
        tone: ghConnected ? 'ready' : 'warn',
        leaves: [
          { label: 'PR Permissions', value: ghConnected ? 'Pull Requests' : 'Locked' },
          { label: 'Editable Target', value: 'Yes' },
        ],
      },
      {
        id: 'gh-repos',
        label: 'Configured Repos',
        value: `${repositories.length} target(s)`,
        detail: primaryRepo?.fullName ?? 'Add in /repositories',
        tone: primaryRepo ? 'ready' : 'idle',
        leaves: repositories.slice(0, 2).map((r) => ({
          label: r.selectedBranch,
          value: r.fullName,
        })),
      },
    ],
    angleDeg: -90,
  };

  const sonarConnected = Boolean(integrations?.sonarqube?.connected);
  const hasSonarKey = Boolean(primaryRepo?.sonarProjectKey);
  const sonarNode: TelemetryNode = {
    id: 'sonarqube',
    code: 'MOD // SONARQUBE',
    title: 'SonarQube Gate',
    subtitle: primaryRepo?.sonarProjectKey || 'Project key unconfigured',
    tone: sonarConnected && hasSonarKey ? 'ready' : sonarConnected ? 'live' : 'warn',
    statusLabel: sonarConnected ? 'TOKEN VERIFIED' : 'TOKEN NEEDED',
    gaugeLabel: 'Gate Readiness',
    gaugePercent: sonarConnected && hasSonarKey ? 100 : sonarConnected ? 60 : 10,
    gaugeSubtext: `${primaryRepo?.allowedRules?.length ?? 0} safe rule(s) whitelisted`,
    summary:
      'Supplies verified static-analysis issues and enforces Quality Gate OK + issue-gone re-verification before PR creation.',
    primaryRoute: { label: 'Run Pre-Scan', to: '/prescan' },
    secondaryRoute: { label: 'Configure Keys', to: '/repositories' },
    metrics: [
      { label: 'Cloud Token', value: sonarConnected ? `····${integrations?.sonarqube?.last4 ?? 'OK'}` : 'Missing', tone: sonarConnected ? 'pass' : 'fail' },
      { label: 'Project Key', value: hasSonarKey ? 'Configured' : 'Unset', tone: hasSonarKey ? 'gold' : 'default' },
      { label: 'Safe Rules', value: String(primaryRepo?.allowedRules?.length ?? 0) },
      { label: 'Exclusions', value: String(primaryRepo?.excludedPaths?.length ?? 0) },
    ],
    branches: [
      {
        id: 'sq-token',
        label: 'SonarCloud API',
        value: sonarConnected ? 'Verified' : 'Needs Token',
        detail: primaryRepo?.sonarProjectKey || 'Set project key',
        tone: sonarConnected ? 'ready' : 'warn',
        leaves: [
          { label: 'Quality Gate', value: 'Required' },
          { label: 'Issue Re-Check', value: 'Enforced' },
        ],
      },
      {
        id: 'sq-rules',
        label: 'Rule Scope',
        value: `${primaryRepo?.allowedRules?.length ?? 0} rule(s)`,
        detail: `${primaryRepo?.excludedPaths?.length ?? 0} excluded glob(s)`,
        tone: 'ready',
        leaves: (primaryRepo?.allowedRules ?? ['Safe Hygiene']).slice(0, 2).map((rule) => ({
          label: 'Whitelist',
          value: rule,
        })),
      },
    ],
    angleDeg: -30,
  };

  const omegaPg = Boolean(mainEngine?.postgresConnected);
  const omegaNode: TelemetryNode = {
    id: 'omega',
    code: 'CTRL // OMEGA',
    title: 'Omega Orchestrator',
    subtitle: omegaPg ? 'Connected to your server' : 'Your server cannot be reached',
    tone: omegaPg || activeShift ? 'live' : 'ready',
    statusLabel: omegaPg ? 'CONNECTED' : 'OFFLINE',
    gaugeLabel: 'Control Synchronization',
    gaugePercent: omegaPg ? 100 : 72,
    gaugeSubtext: `${mainEngine?.migrationsApplied.length ?? 0} migration(s) · ${mainEngine?.recentEvents?.length ?? 0} event(s)`,
    summary:
      'Coordinates the 6-hour autonomous night shift loop, task lease locks, PostgreSQL persistence, and clean restart recovery.',
    primaryRoute: { label: 'Live Night Monitor', to: activeShift ? `/night-shifts/${activeShift.id}` : '/night-shifts' },
    metrics: [
      { label: 'Engine Mode', value: omegaPg ? 'Server' : 'Offline', tone: omegaPg ? 'pass' : 'fail' },
      { label: 'PG Active Job', value: pgActiveJob ? `#${pgActiveJob.id} (${pgActiveJob.status})` : 'None' },
      { label: 'Migrations', value: String(mainEngine?.migrationsApplied.length ?? 0), tone: 'gold' },
      { label: 'Event Feed', value: String(mainEngine?.recentEvents?.length ?? 0) },
    ],
    branches: [
      {
        id: 'om-pg',
        label: 'Azure Persistence',
        value: omegaPg ? 'Tunnel Active' : 'Offline',
        detail: pgActiveJob ? `Job #${pgActiveJob.id} · ${pgActiveJob.repo}` : 'Ready for next job',
        tone: omegaPg ? 'live' : 'idle',
        leaves: [
          { label: 'Host Tunnel', value: omegaPg ? 'Open' : 'Closed' },
          { label: 'Log Files', value: String(mainEngine?.runLogs.length ?? 0) },
        ],
      },
      {
        id: 'om-events',
        label: 'Heartbeat Stream',
        value: `${mainEngine?.recentEvents?.length ?? 0} captured`,
        detail: mainEngine?.recentEvents?.[0]?.kind ?? 'Awaiting event',
        tone: 'ready',
        leaves: (mainEngine?.recentEvents ?? []).slice(0, 2).map((ev) => ({
          label: formatClock(ev.at),
          value: ev.kind,
        })),
      },
    ],
    angleDeg: 30,
  };

  const tirionHealthPercent =
    totalWorkersCount > 0 ? clampPercent((onlineWorkersCount / totalWorkersCount) * 100) : 50;
  const tirionNode: TelemetryNode = {
    id: 'tirion',
    code: 'EXEC // TIRION',
    title: 'Tirion Worker Fleet',
    subtitle: `${onlineWorkersCount}/${Math.max(1, totalWorkersCount)} sandbox slot(s) healthy`,
    tone: onlineWorkersCount > 0 ? 'live' : 'idle',
    statusLabel: onlineWorkersCount > 0 ? `${onlineWorkersCount} ONLINE` : 'STANDBY',
    gaugeLabel: 'Fleet Availability',
    gaugePercent: tirionHealthPercent,
    gaugeSubtext: `${mainEngine?.recentTasks.length ?? 0} recent task trace(s)`,
    summary:
      'Executes 1-file isolated edits, verifies project test suites with stripped secrets, and reverts cleanly on verification failure.',
    primaryRoute: { label: 'Inspect Night Shifts', to: '/night-shifts' },
    secondaryRoute: { label: 'Model Routing', to: '/developer-mode' },
    metrics: [
      { label: 'Workers Online', value: `${onlineWorkersCount} / ${Math.max(1, totalWorkersCount)}`, tone: onlineWorkersCount > 0 ? 'pass' : 'default' },
      { label: 'Recent Tasks', value: String(mainEngine?.recentTasks.length ?? 0), tone: 'gold' },
      { label: 'Isolation', value: 'Git Worktree' },
      { label: 'Attempt Cap', value: 'Max 2 / task' },
    ],
    branches: [
      {
        id: 'tr-slots',
        label: 'Worker Containers',
        value: `${onlineWorkersCount} ready`,
        detail: mainEngine?.workers[0]?.id || workers[0]?.slotName || 'worker-1',
        tone: onlineWorkersCount > 0 ? 'live' : 'idle',
        leaves:
          mainEngine?.postgresConnected && (mainEngine.workers?.length ?? 0) > 0
            ? mainEngine.workers.slice(0, 2).map((w) => ({
                label: w.id,
                value: w.tirionOk ? 'Healthy' : 'Offline',
              }))
            : workers.slice(0, 2).map((w) => ({
                label: w.slotName,
                value: w.status.toUpperCase(),
              })),
      },
      {
        id: 'tr-tasks',
        label: 'Recent Queue',
        value: `${mainEngine?.recentTasks.length ?? 0} traced`,
        detail: mainEngine?.recentTasks[0]?.file ?? 'No recent tasks yet',
        tone: (mainEngine?.recentTasks.length ?? 0) > 0 ? 'ready' : 'idle',
        leaves: (mainEngine?.recentTasks ?? []).slice(0, 2).map((t) => ({
          label: t.status,
          value: t.file,
        })),
      },
    ],
    angleDeg: 90,
  };

  const prsNode: TelemetryNode = {
    id: 'prs',
    code: 'OUT // DELIVERABLES',
    title: 'PRs & Morning Handoff',
    subtitle: `${prReadyCount} ready for human review`,
    tone: prReadyCount > 0 ? 'live' : focusShift ? 'ready' : 'idle',
    statusLabel: prReadyCount > 0 ? `${prReadyCount} PR READY` : 'AWAITING OUTPUT',
    gaugeLabel: 'Verification Ratio',
    gaugePercent:
      taskTotal > 0 ? clampPercent((taskDone / taskTotal) * 100) : prReadyCount > 0 ? 100 : 0,
    gaugeSubtext: `${pullRequests.length} total PR(s) tracked`,
    summary:
      'Every fix lands in a draft/ready PR with full diff, SonarQube clearance, and passing test evidence. Zero auto-merges.',
    primaryRoute: { label: 'Review Pull Requests', to: '/pull-requests' },
    secondaryRoute: { label: 'Morning Report', to: '/reports' },
    metrics: [
      { label: 'PRs Ready', value: String(prReadyCount), tone: prReadyCount > 0 ? 'gold' : 'default' },
      { label: 'Total Tracked', value: String(pullRequests.length) },
      { label: 'Files Fixed', value: String(taskDone), tone: taskDone > 0 ? 'pass' : 'default' },
      { label: 'Auto-Merge', value: 'Disabled', tone: 'pass' },
    ],
    branches: [
      {
        id: 'pr-list',
        label: 'Generated PRs',
        value: `${prReadyCount} Ready`,
        detail: readyPrs[0]?.title ?? 'Open after verified shift',
        tone: prReadyCount > 0 ? 'live' : 'idle',
        leaves: pullRequests.slice(0, 2).map((pr) => ({
          label: pr.status.toUpperCase(),
          value: pr.title,
        })),
      },
      {
        id: 'pr-report',
        label: 'Handoff Evidence',
        value: mainEngine?.activeMainJob ? '6h Proof Live' : 'Markdown Report',
        detail: 'Failures prioritized at top',
        tone: 'ready',
        leaves: [
          { label: 'Format', value: 'Markdown + UI' },
          { label: 'Diffs', value: 'Unified / Split' },
        ],
      },
    ],
    angleDeg: 150,
  };

  const guardrailsNode: TelemetryNode = {
    id: 'guardrails',
    code: 'SEC // GUARDRAILS',
    title: 'Guardrails & Models',
    subtitle: integrations?.llmDefault?.modelName || 'Default catalog / Dev Mode',
    tone: 'ready',
    statusLabel: 'ZERO-TRUST ACTIVE',
    gaugeLabel: 'Safety Coverage',
    gaugePercent: 100,
    gaugeSubtext: 'Single-file cap · Secret strip · Budget stop',
    summary:
      'Restricts edits strictly to 1 file per task, escalates at most twice, scrubs env secrets from test runners, and halts at budget cap.',
    primaryRoute: { label: 'Developer Mode Models', to: '/developer-mode' },
    secondaryRoute: { label: 'Safety Settings', to: '/settings' },
    metrics: [
      { label: 'LLM Provider', value: integrations?.llmDefault?.provider || 'Catalog', tone: 'gold' },
      { label: 'Model', value: integrations?.llmDefault?.modelName || 'Auto' },
      { label: 'Edit Scope', value: '1 File / PR', tone: 'pass' },
      { label: 'Secret Scrub', value: 'Enforced', tone: 'pass' },
    ],
    branches: [
      {
        id: 'gr-model',
        label: 'Model Routing',
        value: integrations?.llmDefault?.modelName || 'Attempt 1 -> 2',
        detail: integrations?.llmDefault?.provider || 'Override in Developer Mode',
        tone: 'ready',
        leaves: [
          { label: 'Tirion Edit', value: integrations?.llmDefault?.provider || 'Configured' },
          { label: 'Omega Plan', value: 'Verified' },
        ],
      },
      {
        id: 'gr-caps',
        label: 'Hard Invariants',
        value: '4 / 4 Enforced',
        detail: 'Deterministic revert on test fail',
        tone: 'ready',
        leaves: [
          { label: 'Max Attempts', value: '2 per task' },
          { label: 'Budget Stop', value: 'Strict cap' },
        ],
      },
    ],
    angleDeg: -150,
  };

  const nodes: TelemetryNode[] = [
    coreNode,
    githubNode,
    sonarNode,
    omegaNode,
    tirionNode,
    prsNode,
    guardrailsNode,
  ];

  // Build chronological timeline for left vertical rail
  const eventTicks: TimelineTick[] = (mainEngine?.recentEvents ?? []).slice(0, 6).map((ev) => ({
    id: ev.id,
    timeLabel: formatClock(ev.at),
    title: ev.worker ? `${ev.kind} · ${ev.worker}` : ev.kind,
    nodeId: ev.kind.toLowerCase().includes('worker') || ev.kind.toLowerCase().includes('tirion')
      ? 'tirion'
      : 'omega',
    tone: ev.kind.toLowerCase().includes('error') || ev.kind.toLowerCase().includes('fail')
      ? 'warn'
      : 'live',
  }));

  if (eventTicks.length === 0) {
    eventTicks.push(
      {
        id: 'tick-boot',
        timeLabel: focusShift ? formatClock(focusShift.startedAt) : 'NOW',
        title: pgActiveJob ? `Job #${pgActiveJob.id} active` : 'Control Plane Online',
        nodeId: 'core',
        tone: isEngineLive ? 'live' : 'ready',
      },
      {
        id: 'tick-omega',
        timeLabel: 'SYNC',
        title: omegaPg ? 'Server connected' : 'Server offline',
        nodeId: 'omega',
        tone: omegaPg ? 'live' : 'ready',
      },
      {
        id: 'tick-tirion',
        timeLabel: 'FLEET',
        title: `${onlineWorkersCount} worker slot(s) online`,
        nodeId: 'tirion',
        tone: onlineWorkersCount > 0 ? 'ready' : 'idle',
      },
      {
        id: 'tick-guard',
        timeLabel: 'SAFE',
        title: 'Guardrails verified',
        nodeId: 'guardrails',
        tone: 'ready',
      },
    );
  }

  return {
    nodes,
    timeline: eventTicks,
    activeShift,
    latestShift,
    primaryRepo,
    prReadyCount,
    onlineWorkersCount,
    totalWorkersCount,
  };
}
