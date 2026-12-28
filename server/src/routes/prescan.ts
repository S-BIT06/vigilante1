import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { normalizeRules, type PreScanCheckItem, type PreScanIssueBucket } from '@vigilante/shared';
import type { VigilanteDb } from '../db/index.js';
import { encryptedCredentials, preScans, repositories } from '../db/schema.js';
import { decryptSecret } from '../security/crypto.js';
import { makeRequireAuth } from '../security/authMiddleware.js';
import { fetchGitHubRepoCheck } from '../services/github.js';
import { verifySonarQubeToken } from '../services/sonarqube.js';
import { AUTOMATIC_ANALYSIS_WARNING, connectionFor, previewShift, type ShiftPreview } from '../services/engineShifts.js';
import { getMainEngineStatus } from '../services/mainEngineBridge.js';

export function registerPreScanRoutes(app: FastifyInstance, db: VigilanteDb) {
  const requireAuth = makeRequireAuth(db);

  app.get('/api/prescans/latest', { preHandler: [requireAuth] }, async (request, reply) => {
    const repositoryId = (request.query as { repositoryId?: string }).repositoryId;
    const rows = repositoryId
      ? await db
          .select()
          .from(preScans)
          .where(
            and(
              eq(preScans.userId, request.auth!.userId),
              eq(preScans.repositoryId, repositoryId),
            ),
          )
          .orderBy(desc(preScans.createdAt))
          .limit(1)
      : await db
          .select()
          .from(preScans)
          .where(eq(preScans.userId, request.auth!.userId))
          .orderBy(desc(preScans.createdAt))
          .limit(1);

    const scan = rows[0];
    if (!scan) {
      return reply.send({ prescan: null });
    }

    return reply.send({
      prescan: {
        ...scan,
        checks: JSON.parse(scan.checksJson) as PreScanCheckItem[],
        issuesSummary: JSON.parse(scan.issuesSummaryJson) as {
          totalIssues: number;
          buckets: PreScanIssueBucket[];
          issues: unknown[];
        },
        clarifications: JSON.parse(scan.clarificationsJson) as string[],
      },
    });
  });

  app.post('/api/repositories/:id/prescan', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const repoRows = await db
      .select()
      .from(repositories)
      .where(and(eq(repositories.id, id), eq(repositories.userId, request.auth!.userId)))
      .limit(1);
    const repo = repoRows[0];
    if (!repo) {
      return reply.status(404).send({ error: 'Repository not found.' });
    }

    const creds = await db
      .select()
      .from(encryptedCredentials)
      .where(eq(encryptedCredentials.userId, request.auth!.userId));

    const ghCred = creds.find((c) => c.kind === 'github_oauth');
    const sonarCred = creds.find((c) => c.kind === 'sonarqube');
    const githubToken = ghCred ? decryptSecret(ghCred) : '';
    const sonarToken = sonarCred ? decryptSecret(sonarCred) : '';

    const checks: PreScanCheckItem[] = [];

    // 1. Repository access, CI, branch protection
    let repoCheck = {
      accessible: false,
      defaultBranch: repo.selectedBranch,
      branchProtected: null as boolean | null,
      hasWorkflows: false,
    };
    if (githubToken) {
      repoCheck = await fetchGitHubRepoCheck(
        githubToken,
        repo.githubOwner,
        repo.githubName,
        repo.selectedBranch,
      );
    }

    checks.push({
      key: 'repository_access',
      label: 'Repository access',
      status: repoCheck.accessible ? 'pass' : 'fail',
      detail: repoCheck.accessible
        ? `Connected to ${repo.fullName} on branch ${repo.selectedBranch}.`
        : 'Cannot access this GitHub repository with your current credentials.',
      fixGuidance: repoCheck.accessible
        ? 'Access verified.'
        : 'Reconnect GitHub or verify the repository owner/name and branch in Repositories.',
    });

    // 2. SonarQube token
    const sonarCheck = sonarToken
      ? await verifySonarQubeToken(sonarToken, repo.sonarProjectKey ?? undefined)
      : { valid: false, projectAccessible: false, error: 'No SonarQube Cloud token saved.' };

    checks.push({
      key: 'sonarqube_token',
      label: 'SonarQube Cloud token',
      status:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? 'pass'
          : sonarCheck.valid
          ? 'warning'
          : 'fail',
      detail:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? repo.sonarProjectKey
            ? `Token valid and project "${repo.sonarProjectKey}" reachable.`
            : 'Token valid.'
          : sonarCheck.error || 'SonarQube validation failed.',
      fixGuidance:
        sonarCheck.valid && sonarCheck.projectAccessible
          ? 'SonarQube verified.'
          : 'Enter a valid SonarQube Cloud token and project key in Setup or Settings.',
    });

    // 3. The fixing tool runs on the server, with the model account signed in there
    const mainEngine = await getMainEngineStatus();
    const onlineWorkers = mainEngine.workers.filter((w) => w.online);
    const canFix = onlineWorkers.some((w) => w.tirionOk);
    checks.push({
      key: 'model_key_quota',
      label: 'Fixing tool on your server',
      status: canFix ? 'pass' : onlineWorkers.length > 0 ? 'fail' : 'warning',
      detail: canFix
        ? 'Tirion is signed in and ready.'
        : onlineWorkers.length > 0
          ? 'Tirion is not signed in on your server.'
          : 'Not known, because no worker is running.',
      fixGuidance: canFix ? 'Ready.' : 'Sign in to Tirion on the server, then check again.',
    });

    // 4. Main branch tests pass (verified via GitHub check runs / workflow presence)
    let mainTestsStatus: 'pass' | 'warning' | 'fail' = 'warning';
    let mainTestsDetail = 'Could not inspect recent CI test checks; your server runs the tests before opening any PR.';
    if (githubToken && repoCheck.accessible) {
      try {
        const res = await fetch(
          `https://api.github.com/repos/${repo.githubOwner}/${repo.githubName}/commits/${encodeURIComponent(
            repo.selectedBranch,
          )}/check-runs`,
          {
            headers: {
              Authorization: `Bearer ${githubToken}`,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'Vigilante-Agent',
            },
          },
        );
        if (res.ok) {
          const runs = (await res.json()) as {
            check_runs?: Array<{ status: string; conclusion: string | null }>;
          };
          const list = runs.check_runs ?? [];
          if (list.some((r) => r.conclusion === 'failure')) {
            mainTestsStatus = 'fail';
            mainTestsDetail = `Latest commit on ${repo.selectedBranch} has failing CI checks.`;
          } else if (list.some((r) => r.conclusion === 'success')) {
            mainTestsStatus = 'pass';
            mainTestsDetail = `Latest CI checks on ${repo.selectedBranch} passed.`;
          }
        }
      } catch {
        // Keep warning
      }
    }
    checks.push({
      key: 'main_tests_pass',
      label: 'Tests pass on main branch',
      status: mainTestsStatus,
      detail: mainTestsDetail,
      fixGuidance:
        mainTestsStatus === 'fail'
          ? `Fix failing tests on ${repo.selectedBranch} before starting a night shift.`
          : 'Confirm your test command runs cleanly locally.',
    });

    // 5. CI enabled
    checks.push({
      key: 'ci_enabled',
      label: 'CI enabled',
      status: 'pass',
      detail: repoCheck.hasWorkflows
        ? 'GitHub Actions workflows also check each pull request.'
        : 'Not needed: your server builds, tests and scans every fix itself.',
      fixGuidance: 'Nothing to do.',
    });

    // 6. Branch protection
    checks.push({
      key: 'branch_protection',
      label: 'Branch protection',
      status: repoCheck.branchProtected === true ? 'pass' : 'warning',
      detail:
        repoCheck.branchProtected === true
          ? `Branch "${repo.selectedBranch}" is protected against direct pushes.`
          : `Branch protection status on "${repo.selectedBranch}" is off or restricted from reading.`,
      fixGuidance:
        repoCheck.branchProtected === true
          ? 'Protection active.'
          : 'Require pull request reviews on your base branch in GitHub settings.',
    });

    // 7. Workers online
    checks.push({
      key: 'workers_online',
      label: 'Workers online',
      status: onlineWorkers.length > 0 ? 'pass' : 'fail',
      detail: !mainEngine.postgresConnected
        ? mainEngine.note
        : onlineWorkers.length > 0
          ? `Your server is ready (${onlineWorkers.map((w) => w.id).join(', ')}).`
          : 'Your server is reachable, but no worker is running on it.',
      fixGuidance:
        onlineWorkers.length > 0 ? 'Ready.' : 'Start the worker service on your server, then check again.',
    });

    // What tonight's shift would fix, by the same rules the server uses
    let preview: ShiftPreview | null = null;
    let previewError: string | null = null;
    if (sonarCheck.valid && githubToken) {
      try {
        preview = await previewShift(await connectionFor(db, repo), {
          allowedRules: normalizeRules(JSON.parse(repo.allowedRulesJson) as string[]),
          excludedFiles: JSON.parse(repo.excludedPathsJson) as string[],
        });
      } catch (err) {
        previewError = err instanceof Error ? err.message : String(err);
      }
    }
    const issues = (preview?.files ?? []).flatMap(({ file, issues: found }) =>
      found.map((issue) => ({ ...issue, filePath: file })),
    );

    const bucketMap = new Map<string, Set<string>>();
    const countMap = new Map<string, number>();
    for (const issue of issues) {
      countMap.set(issue.rule, (countMap.get(issue.rule) ?? 0) + 1);
      const fileSet = bucketMap.get(issue.rule) ?? new Set<string>();
      fileSet.add(issue.filePath);
      bucketMap.set(issue.rule, fileSet);
    }

    const buckets: PreScanIssueBucket[] = [...countMap.entries()].map(([rule, count]) => ({
      rule,
      count,
      files: [...(bucketMap.get(rule) ?? [])],
    }));

    const clarifications: string[] = [];
    if (previewError) clarifications.push(previewError);
    if (preview && !preview.analysed) {
      clarifications.push(
        'SonarQube has not scanned this repository yet. The first night shift scans it before fixing anything.',
      );
    } else if (preview && preview.qualifying === 0) {
      const offRules = preview.notAllowed.map(({ rule, count }) => `${rule} (${count})`).join(', ');
      clarifications.push(
        `A shift would fix nothing with today's rules.${offRules ? ` Rules with issues that are switched off: ${offRules}.` : ''}`,
      );
    }
    if (preview?.scansItself) clarifications.push(AUTOMATIC_ANALYSIS_WARNING);
    if (repoCheck.branchProtected === false) {
      clarifications.push(
        `Branch "${repo.selectedBranch}" is not protected; Vigilante still opens PRs only and never merges automatically.`,
      );
    }

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasWarn = checks.some((c) => c.status === 'warning');
    const status = hasFail ? 'failed' : hasWarn ? 'warning' : 'passed';

    const estimatedMinutes = issues.length * 2;
    const estimatedCostUsd = Number((issues.length * 0.012).toFixed(3));
    const scanId = crypto.randomUUID();
    const now = new Date().toISOString();

    await db.insert(preScans).values({
      id: scanId,
      userId: request.auth!.userId,
      repositoryId: repo.id,
      status,
      checksJson: JSON.stringify(checks),
      issuesSummaryJson: JSON.stringify({
        totalIssues: issues.length,
        buckets,
        issues,
      }),
      estimatedMinutes,
      estimatedCostUsd,
      clarificationsJson: JSON.stringify(clarifications),
      createdAt: now,
    });

    return reply.status(201).send({
      prescan: {
        id: scanId,
        repositoryId: repo.id,
        status,
        checks,
        issuesSummary: {
          totalIssues: issues.length,
          buckets,
          issues,
        },
        estimatedMinutes,
        estimatedCostUsd,
        clarifications,
        createdAt: now,
      },
    });
  });
}
