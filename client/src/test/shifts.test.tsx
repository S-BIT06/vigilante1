import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { DEFAULT_SAFE_SONAR_RULES } from '@vigilante/shared';
import { ApiError, apiRequest } from '../lib/api';
import { SetupAndReposPage } from '../pages/SetupAndReposPage';
import { StartShiftPage } from '../pages/StartShiftPage';

vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  apiRequest: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user, refreshSession }),
}));
const user = { id: 'u1', defaultGithubOwner: 'me' };
const refreshSession = vi.fn().mockResolvedValue(undefined);

const repo = (id: string, name: string, extra: object = {}) => ({
  id,
  githubOwner: 'me',
  githubName: name,
  fullName: `me/${name}`,
  selectedBranch: 'main',
  sonarProjectKey: `me_${name}`,
  sonarOrg: 'me-org',
  allowedRules: [...DEFAULT_SAFE_SONAR_RULES],
  excludedPaths: ['dist/**'],
  ...extra,
});

type Handler = (body: Record<string, unknown>) => unknown;

/** Answers requests by "METHOD path" and returns the bodies that were sent. */
function answer(handlers: Record<string, Handler>) {
  const sent: Array<{ route: string; body: Record<string, unknown> }> = [];
  vi.mocked(apiRequest).mockImplementation(async (path: string, options: RequestInit = {}) => {
    const route = `${options.method ?? 'GET'} ${path}`;
    const body = options.body ? JSON.parse(String(options.body)) : {};
    if (options.method) sent.push({ route, body });
    if (!handlers[route]) throw new Error(`unexpected request ${route}`);
    return handlers[route](body) as never;
  });
  return sent;
}

describe('starting a shift', () => {
  beforeEach(() => vi.clearAllMocks());

  it('warns when nothing qualifies and starts only after a second click', async () => {
    const warning = 'This shift would fix nothing.';
    const sent = answer({
      'GET /api/repositories': () => ({ repositories: [repo('r1', 'app')] }),
      'POST /api/shifts': (body) => {
        if (!body.force) throw new ApiError(409, warning, { code: 'confirm_start', warnings: [warning] });
        return { shiftId: 's1', preview: { analysed: true, qualifying: 0, files: 0 } };
      },
    });
    render(<MemoryRouter><StartShiftPage /></MemoryRouter>);
    await userEvent.click(await screen.findByRole('button', { name: 'Start night shift' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(warning);
    expect(screen.queryByText('You can turn off your PC')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    expect(await screen.findByText('You can turn off your PC')).toBeInTheDocument();
    expect(sent.map(({ body }) => body.force)).toEqual([false, true]);
  });

  it('uses the rules of the chosen repository and lets the user add one', async () => {
    const sent = answer({
      'GET /api/repositories': () => ({ repositories: [repo('r1', 'app'), repo('r2', 'shop', { allowedRules: ['S1128', 'S1116'] })] }),
      'POST /api/shifts': () => ({ shiftId: 's1', preview: { analysed: true, qualifying: 2, files: 1 } }),
    });
    render(<MemoryRouter><StartShiftPage /></MemoryRouter>);
    await userEvent.selectOptions(await screen.findByLabelText('Target Repository'), 'r2');
    await userEvent.type(screen.getByLabelText('Add a SonarQube rule'), 'typescript:s1125{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Start night shift' }));
    expect(await screen.findByText(/2 issue\(s\) in 1 file\(s\)/)).toBeInTheDocument();
    expect(sent[0].body).toMatchObject({ repositoryId: 'r2', allowedRules: ['S1128', 'S1116', 'S1125'], maxPullRequests: 10 });
  });
});

describe('connecting repositories', () => {
  it('adds a second one next to the first', async () => {
    const repositories = [repo('r1', 'app')];
    const sent = answer({
      'GET /api/integrations': () => ({ github: { connected: true, username: 'me' }, sonarqube: { connected: true } }),
      'GET /api/repositories': () => ({ repositories }),
      'GET /api/github/repos': () => ({ connected: true, defaultGithubOwner: 'me', repos: [] }),
      'POST /api/repositories': (body) => {
        const added = repo('r2', String(body.githubName));
        repositories.unshift(added);
        return { repository: added };
      },
    });
    render(<MemoryRouter><SetupAndReposPage mode="repositories" /></MemoryRouter>);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect another' }));
    await userEvent.type(screen.getByLabelText('Repository Name'), 'shop');
    await userEvent.click(screen.getByRole('button', { name: 'Connect repository' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'me/shop (main)' })).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByRole('button', { name: 'me/app (main)' })).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ githubOwner: 'me', githubName: 'shop', selectedBranch: 'main' });
  });
});
