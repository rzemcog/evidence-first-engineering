-- Additive migration 003: owner username/password authentication and web session assurance.
-- Strictly idempotent and safe to re-run on an already migrated database.

BEGIN;

-- 1. Add optional username and password_hash columns to subjects.
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS username text NULL;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS password_hash text NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.subjects'::regclass
          AND conname = 'subjects_username_key'
    ) THEN
        ALTER TABLE subjects ADD CONSTRAINT subjects_username_key UNIQUE (username);
    END IF;
END;
$$;

ALTER TABLE subjects DROP CONSTRAINT IF EXISTS subjects_username_password_check;
ALTER TABLE subjects ADD CONSTRAINT subjects_username_password_check CHECK (
    username IS NULL OR (
        password_hash IS NOT NULL
        AND length(username) BETWEEN 3 AND 100
    )
);

-- 2. Add optional auth_assurance column to subject_credentials for password sessions.
ALTER TABLE subject_credentials ADD COLUMN IF NOT EXISTS auth_assurance text NULL;

-- 3. Ensure least-privilege grants for efer_app (append-only: no UPDATE or DELETE).
GRANT SELECT, INSERT ON subjects, subject_credentials TO efer_app;

COMMIT;
