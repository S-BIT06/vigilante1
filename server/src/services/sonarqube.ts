import { config } from '../config.js';

function authHeaders(token: string) {
  const basic = Buffer.from(`${token}:`).toString('base64');
  return {
    Authorization: `Basic ${basic}`,
    Accept: 'application/json',
  };
}

export async function verifySonarQubeToken(
  token: string,
  projectKey?: string,
): Promise<{ valid: boolean; projectAccessible: boolean; error?: string }> {
  try {
    const authRes = await fetch(`${config.sonarHostUrl}/api/authentication/validate`, {
      headers: authHeaders(token),
    });
    if (!authRes.ok) {
      return { valid: false, projectAccessible: false, error: `SonarCloud HTTP ${authRes.status}` };
    }
    const authJson = (await authRes.json()) as { valid?: boolean };
    if (!authJson.valid) {
      return { valid: false, projectAccessible: false, error: 'SonarQube token was rejected.' };
    }

    if (!projectKey) {
      return { valid: true, projectAccessible: true };
    }

    const projRes = await fetch(
      `${config.sonarHostUrl}/api/components/show?component=${encodeURIComponent(projectKey)}`,
      { headers: authHeaders(token) },
    );
    return {
      valid: true,
      projectAccessible: projRes.ok,
      error: projRes.ok ? undefined : `Project ${projectKey} not accessible with this token.`,
    };
  } catch (err) {
    return {
      valid: false,
      projectAccessible: false,
      error: err instanceof Error ? err.message : 'SonarQube Cloud cannot be reached.',
    };
  }
}

async function getJson<T>(token: string, path: string): Promise<T | null> {
  try {
    const res = await fetch(`${config.sonarHostUrl}${path}`, { headers: authHeaders(token) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** The organization of a project. For a project that does not exist yet: the user's organization, if there is only one. */
export async function findSonarOrganization(token: string, projectKey: string): Promise<string | null> {
  const project = await getJson<{ component?: { organization?: string } }>(
    token,
    `/api/components/show?component=${encodeURIComponent(projectKey)}`,
  );
  if (project?.component?.organization) return project.component.organization;
  const mine = await getJson<{ organizations?: Array<{ key: string }> }>(
    token,
    '/api/organizations/search?member=true',
  );
  return mine?.organizations?.length === 1 ? mine.organizations[0].key : null;
}
