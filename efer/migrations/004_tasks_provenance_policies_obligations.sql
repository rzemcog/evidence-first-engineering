-- Additive migration 004: task_events append-only lifecycle table (packages 19-25).
-- Strictly idempotent and safe to re-run on an already migrated database.

BEGIN;

-- 1. Create append-only task_events table separated from the task contract (entities kind='task').
CREATE TABLE IF NOT EXISTS task_events (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects(id),
    task_entity_id uuid NOT NULL,
    task_rev integer NOT NULL CHECK (task_rev > 0),
    attempt_no integer NOT NULL CHECK (attempt_no > 0),
    state text NOT NULL CHECK (state IN (
        'planned','running','completed','failed',
        'cancelled','deferred','paused_policy_change','rejected'
    )),
    subject_id uuid NULL REFERENCES subjects(id),
    policy_entity_id uuid NULL,
    policy_rev integer NULL,
    reason text NULL CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 2000),
    evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT task_events_policy_pair_check
        CHECK ((policy_entity_id IS NULL) = (policy_rev IS NULL)),
    CONSTRAINT task_events_policy_rev_check
        CHECK (policy_rev IS NULL OR policy_rev > 0),
    CONSTRAINT task_events_task_fkey
        FOREIGN KEY (project_id, task_entity_id, task_rev)
        REFERENCES revisions(project_id, entity_id, rev),
    CONSTRAINT task_events_policy_fkey
        FOREIGN KEY (project_id, policy_entity_id, policy_rev)
        REFERENCES revisions(project_id, entity_id, rev)
);

CREATE INDEX IF NOT EXISTS task_events_task_created_idx
    ON task_events (project_id, task_entity_id, created_at);

CREATE INDEX IF NOT EXISTS task_events_task_attempt_idx
    ON task_events (project_id, task_entity_id, attempt_no);

-- 2. Enforce task kind and AD-012 attempt transition rules on insert.
CREATE OR REPLACE FUNCTION enforce_task_event_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    task_kind text;
    last_attempt_state text;
    last_any_attempt integer;
    last_any_state text;
BEGIN
    SELECT kind INTO task_kind
    FROM entities
    WHERE project_id = NEW.project_id
      AND id = NEW.task_entity_id
    FOR UPDATE;

    IF task_kind IS NULL OR task_kind <> 'task' THEN
        RAISE EXCEPTION 'task_events requires an entity with kind=task';
    END IF;

    SELECT state INTO last_attempt_state
    FROM task_events
    WHERE project_id = NEW.project_id
      AND task_entity_id = NEW.task_entity_id
      AND attempt_no = NEW.attempt_no
    ORDER BY created_at DESC, event_id DESC
    LIMIT 1;

    IF last_attempt_state = 'cancelled' THEN
        RAISE EXCEPTION 'attempt % is cancelled (terminal state); further transitions are forbidden in the same attempt', NEW.attempt_no;
    END IF;

    IF last_attempt_state = 'rejected' THEN
        RAISE EXCEPTION 'attempt % is rejected; new work requires a new attempt_no > %', NEW.attempt_no, NEW.attempt_no;
    END IF;

    SELECT attempt_no, state INTO last_any_attempt, last_any_state
    FROM task_events
    WHERE project_id = NEW.project_id
      AND task_entity_id = NEW.task_entity_id
    ORDER BY created_at DESC, event_id DESC
    LIMIT 1;

    IF last_any_state = 'rejected' AND NEW.attempt_no <= last_any_attempt THEN
        RAISE EXCEPTION 'after rejected state in attempt %, new work requires attempt_no > %', last_any_attempt, last_any_attempt;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS task_event_rules ON task_events;
CREATE TRIGGER task_event_rules BEFORE INSERT ON task_events
FOR EACH ROW EXECUTE FUNCTION enforce_task_event_rules();

-- 3. Enable and force RLS on task_events using project_scope policy.
ALTER TABLE task_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS project_scope ON task_events;
CREATE POLICY project_scope ON task_events TO efer_app
USING (project_id = NULLIF(current_setting('efer.project_id', true), '')::uuid)
WITH CHECK (project_id = NULLIF(current_setting('efer.project_id', true), '')::uuid);

-- 4. Least-privilege grants (append-only: no UPDATE or DELETE).
GRANT SELECT, INSERT ON task_events TO efer_app;

COMMIT;
