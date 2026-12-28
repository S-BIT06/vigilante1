import { z } from 'zod';

export const GLOBAL_STATUS_VALUES = ['idle', 'running', 'paused', 'needs_you'] as const;
export type GlobalStatus = (typeof GLOBAL_STATUS_VALUES)[number];

export const SHIFT_STATUS_VALUES = [
  'idle',
  'running',
  'pausing',
  'paused',
  'completed',
  'failed',
  'needs_you',
  'cancelled',
] as const;
export type ShiftStatus = (typeof SHIFT_STATUS_VALUES)[number];

export const TASK_STATUS_VALUES = [
  'queued',
  'fixing',
  'verifying',
  'done',
  'skipped',
  'needs_you',
] as const;
export type TaskStatus = (typeof TASK_STATUS_VALUES)[number];

export const PR_STATUS_VALUES = ['ready', 'needs_you', 'merged', 'closed', 'rejected'] as const;
export type PullRequestStatus = (typeof PR_STATUS_VALUES)[number];

export const PASSWORD_LEVEL_VALUES = ['empty', 'weak', 'not_bad', 'strong'] as const;
export type PasswordLevel = (typeof PASSWORD_LEVEL_VALUES)[number];

/**
 * The rules Vigilante fixes unless a repository says otherwise. The server's list is engine/config/rules.json; a test keeps the two equal.
 * S7737 (objects as default parameter values) is left out: its usual fix changes what a caller gets that passes only some of the options.
 */
export const SAFE_SONAR_RULES = [
  { key: 'S1128', name: 'Remove unused imports' },
  { key: 'S1481', name: 'Remove unused local variables' },
  { key: 'S1854', name: 'Remove assignments that are never read' },
  { key: 'S3504', name: 'Use let or const instead of var' },
  { key: 'S3863', name: 'Merge imports from the same module' },
  { key: 'S4325', name: 'Remove needless type assertions' },
  { key: 'S6557', name: 'Use startsWith and endsWith' },
  { key: 'S6582', name: 'Use optional chaining' },
  { key: 'S7773', name: 'Use Number methods instead of globals' },
] as const;

export const DEFAULT_SAFE_SONAR_RULES: readonly string[] = SAFE_SONAR_RULES.map((rule) => rule.key);

/** At most this many pull requests of Vigilante are open per repository. */
export const MAX_OPEN_PULL_REQUESTS = 10;

/** The default list of earlier versions, which repositories saved with their own copy. */
const LEGACY_DEFAULT_RULES = 'S1128,S1481,S1854,S6557,S6582';

/**
 * Rule keys as the server knows them: "typescript:S1128" and "javascript:S1128" are both "S1128".
 * Python rules are dropped, and a list that is still the old default becomes today's default.
 */
export function normalizeRules(rules: readonly string[]): string[] {
  const bare = rules
    .filter((rule) => !rule.startsWith('python:'))
    .map((rule) => rule.slice(rule.lastIndexOf(':') + 1).trim().toUpperCase())
    .filter(Boolean);
  const unique = [...new Set(bare)];
  return [...unique].sort().join() === LEGACY_DEFAULT_RULES ? [...DEFAULT_SAFE_SONAR_RULES] : unique;
}

const ruleListSchema = z
  .array(z.string().regex(/^([a-z]+:)?S\d{2,6}$/i, 'A rule looks like S1128'))
  .transform(normalizeRules);

export const DEFAULT_MODEL_CATALOG = [
  { id: 'gpt-4o-mini', provider: 'openai', label: 'Omega Standard (GPT-4o Mini)', isDefault: true },
  { id: 'claude-3-5-sonnet-latest', provider: 'anthropic', label: 'Claude 3.5 Sonnet', isDefault: false },
  { id: 'gemini-3.5-flash-lite', provider: 'gemini', label: 'Gemini 3.5 Flash Lite', isDefault: false },
] as const;

export const gmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid Gmail address')
  .refine((val) => val.endsWith('@gmail.com'), {
    message: 'Sign up requires a @gmail.com address (or continue with GitHub)',
  });

export const signupSchema = z.object({
  email: gmailSchema,
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  displayName: z.string().trim().min(2).max(60).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
  rememberMe: z.boolean().optional().default(false),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16),
  password: z.string().min(8).max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8).max(128),
});

export const updatePreferencesSchema = z.object({
  emailNightFinished: z.boolean().optional(),
  emailNeedsYou: z.boolean().optional(),
  emailBudgetReached: z.boolean().optional(),
  // Empty means: leave it as it is
  displayName: z.string().trim().max(60).optional(),
  defaultGithubOwner: z.string().trim().max(100).optional(),
});

export const createRepositorySchema = z.object({
  githubOwner: z.string().trim().min(1).max(100),
  githubName: z.string().trim().min(1).max(100),
  selectedBranch: z.string().trim().min(1).max(120).default('main'),
  defaultBranch: z.string().trim().min(1).max(120).default('main'),
  sonarProjectKey: z.string().trim().min(1).max(200).optional(),
  sonarOrg: z.string().trim().max(120).optional(),
  allowedRules: ruleListSchema.optional(),
  excludedPaths: z.array(z.string()).optional(),
  isDefaultFromGithub: z.boolean().optional(),
});

export const updateRepositorySchema = z.object({
  githubOwner: z.string().trim().max(100).optional(),
  githubName: z.string().trim().max(100).optional(),
  selectedBranch: z.string().trim().max(120).optional(),
  sonarProjectKey: z.string().trim().max(200).nullable().optional(),
  sonarOrg: z.string().trim().max(120).nullable().optional(),
  allowedRules: ruleListSchema.optional(),
  excludedPaths: z.array(z.string()).optional(),
});

export const startShiftSchema = z.object({
  repositoryId: z.string().min(1),
  windowMinutes: z.number().int().min(15).max(720).default(480),
  budgetLimitUsd: z.number().min(0.5).max(500).default(10),
  maxPullRequests: z.number().int().min(1).max(MAX_OPEN_PULL_REQUESTS).default(MAX_OPEN_PULL_REQUESTS),
  allowedRules: ruleListSchema.refine((rules) => rules.length > 0, 'Select at least one allowed rule'),
  excludedFiles: z.array(z.string().trim().min(1)).default([]),
  isDryRun: z.boolean().optional().default(false),
  /** Start although the check found a problem, for example that no issue qualifies. */
  force: z.boolean().optional().default(false),
});

export const developerModelSlotSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'gemini', 'custom']),
  modelName: z.string().trim().min(1).max(120),
  customEndpoint: z.string().trim().url().optional().or(z.literal('')),
  apiKey: z.string().trim().optional(),
});

export interface PublicUser {
  id: string;
  email: string | null;
  gmailVerified: boolean;
  displayName: string;
  githubUsername: string | null;
  githubAvatarUrl: string | null;
  googleConnected?: boolean;
  googleAvatarUrl?: string | null;
  defaultGithubOwner: string | null;
  hasPassword: boolean;
  developerModeEnabled: boolean;
  tourCompleted: boolean;
  createdAt: string;
}

export interface PreScanCheckItem {
  key:
    | 'repository_access'
    | 'sonarqube_token'
    | 'model_key_quota'
    | 'main_tests_pass'
    | 'ci_enabled'
    | 'branch_protection'
    | 'workers_online';
  label: string;
  status: 'pass' | 'warning' | 'fail';
  detail: string;
  fixGuidance: string;
}

export interface PreScanIssueBucket {
  rule: string;
  count: number;
  files: string[];
}
