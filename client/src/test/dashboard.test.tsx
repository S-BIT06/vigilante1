import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DashboardPage } from '../pages/DashboardPage';

const mockApiRequest = vi.fn();

vi.mock('../lib/api', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'dev@vigilante.local', githubUsername: 'S-BIT06', tourCompleted: true },
    globalStatus: 'running',
    unreadNotifications: 0,
    refreshSession: vi.fn(),
    logout: vi.fn(),
    logoutAll: vi.fn(),
  }),
}));

describe('Developer Dashboard Unified Constellation UI', () => {
  beforeEach(() => {
    mockApiRequest.mockReset();
    mockApiRequest.mockImplementation((path: string) => {
      if (path === '/api/shifts') {
        return Promise.resolve({
          shifts: [],
          workers: [
            {
              id: 'w1',
              slotName: 'tirion-worker-1',
              status: 'idle',
              currentTaskId: null,
              lastHeartbeatAt: '2026-12-23T10:00:00.000Z',
            },
          ],
        });
      }
      if (path === '/api/repositories') {
        return Promise.resolve({
          repositories: [
            {
              id: 'repo1',
              fullName: 'S-BIT06/sharik_lyla_test_case',
              githubOwner: 'S-BIT06',
              githubName: 'sharik_lyla_test_case',
              defaultBranch: 'main',
              selectedBranch: 'main',
              sonarProjectKey: 'S-BIT06_sharik_lyla_test_case',
              allowedRules: ['javascript:S1481'],
              excludedPaths: ['dist/**'],
            },
          ],
        });
      }
      if (path === '/api/pull-requests') {
        return Promise.resolve({
          pullRequests: [
            {
              id: 'pr1',
              title: 'fix: remove unused import in handler',
              branchName: 'vigilante/fix-1',
              status: 'ready',
              githubUrl: 'https://github.com/S-BIT06/sharik_lyla_test_case/pull/1',
              repoFullName: 'S-BIT06/sharik_lyla_test_case',
              createdAt: '2026-12-23T09:00:00.000Z',
            },
          ],
        });
      }
      if (path === '/api/engine/status') {
        return Promise.resolve({
          engine: {
            engineDir: 'd:/projects/vIGILANTE/engine',
            engineSource: 'integrated',
            scriptsPresent: true,
            databaseConfigured: true,
            postgresConnected: true,
            migrationsApplied: ['001_init.sql'],
            mode: 'main_postgres_live',
            activeMainJob: {
              id: '1',
              repo: 'S-BIT06/sharik_lyla_test_case',
              status: 'running',
              budgetUsd: 5.0,
              windowStart: new Date(Date.now() - 15 * 60_000).toISOString(),
              windowEnd: new Date(Date.now() + 45 * 60_000).toISOString(),
              tasksTotal: 4,
              tasksDone: 1,
              pullRequests: 1,
            },
            workers: [{ id: 'azure-worker-1', tirionOk: true, host: '130.33.115.183' }],
            recentTasks: [{ id: 't1', file: 'src/index.ts', status: 'done' }],
            recentEvents: [
              { id: 'e1', kind: 'heartbeat', worker: 'azure-worker-1', at: '2026-12-23T10:00:00.000Z' },
            ],
            runLogs: ['night_shift.log'],
            note: 'Azure PostgreSQL tunnel connected.',
          },
        });
      }
      if (path === '/api/integrations') {
        return Promise.resolve({
          github: { connected: true, username: 'S-BIT06', last4: '9a1f' },
          sonarqube: { connected: true, last4: 'b364' },
          llmDefault: { connected: true, provider: 'gemini', modelName: 'gemini-2.5-flash' },
        });
      }
      return Promise.resolve({});
    });
  });

  it('shows the time and tasks of a shift that was not started from the app', async () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );
    expect((await screen.findAllByText('25%')).length).toBeGreaterThan(0);
    expect(screen.getByText('1 / 4')).toBeInTheDocument();
  });

  it('renders merged Constellation with outer satellite branches, removes requested clutter panels, and updates Inspector on selection', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Developer Dashboard' })).toBeInTheDocument();
    });

    // All removed sections from Improvements.docx are absent
    expect(screen.queryByText(/Shift Timeline/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Fan-Out Tree/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Fan-Out$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/MOD \/\/|SYS \/\/|CTRL \/\/|EXEC \/\/|OUT \/\/|SEC \/\//i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Mission Control$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Engine Link/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Omega & Tirion Worker Fleet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live Control Events & Recent Tasks/i)).not.toBeInTheDocument();

    // Unified Constellation displays BOTH primary nodes AND merged satellite branches together
    expect(screen.getByRole('heading', { name: 'Vigilante Core' })).toBeInTheDocument();
    expect(screen.getByText('SonarCloud API')).toBeInTheDocument();
    expect(screen.getByText('Rule Scope')).toBeInTheDocument();
    expect(screen.getByText('Azure Persistence')).toBeInTheDocument();
    expect(screen.getByText('Identity Auth')).toBeInTheDocument();

    // Clicking a satellite branch or primary star updates InspectorDrawer cleanly
    await user.click(screen.getByRole('button', { name: /SonarCloud API/i }));
    expect(screen.getByRole('heading', { name: 'SonarQube Gate' })).toBeInTheDocument();
    expect(screen.getByText(/Gate Readiness/i)).toBeInTheDocument();

    // Bottom search filter + route links remain intact
    const filterInput = screen.getByLabelText('Filter telemetry nodes or jump');
    await user.type(filterInput, 'omega');
    expect(filterInput).toHaveValue('omega');
    expect(screen.getByRole('link', { name: 'Repos' })).toHaveAttribute('href', '/repositories');
  });
});
