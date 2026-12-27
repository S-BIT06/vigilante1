-- Repositories connected in the app. The app writes these rows; the control process and the workers
-- read them, so a job runs on the repository, branch, rules and keys picked in the app.
--
-- github_token and sonar_token hold AES-256-GCM blobs ({ciphertext, iv, authTag}), encrypted with
-- ENCRYPTION_MASTER_KEY, which only the app and the engine processes know. Never plain text.
CREATE TABLE connections (
  repo text PRIMARY KEY,                    -- owner/name, the same text as jobs.repo
  branch text NOT NULL,
  sonar_project_key text NOT NULL,
  sonar_organization text NOT NULL,
  github_token jsonb NOT NULL,
  sonar_token jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Whether a test in the repository covers the task's file. NULL: not known yet, or a task from
-- before this column existed.
ALTER TABLE tasks ADD COLUMN tested boolean;
