-- Additive migration 005: idea kind, withdrawal approval_kind, link rationale (packages 33, 35, 44, 46, 47, 48, 49, 67).
-- Strictly idempotent and safe to re-run on an already migrated database.

BEGIN;

-- 1. Extend entities.kind CHECK constraint to 14 values (adding 'idea' - package 67).
ALTER TABLE entities DROP CONSTRAINT IF EXISTS entities_kind_check;
ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN (
    'source','intent','term','requirement','evidence_ref',
    'check_action','check_result','evidence','decision','task',
    'policy','acceptance_criterion','evidence_obligation','idea'
));

-- 2. Extend approvals.approval_kind CHECK constraint (adding 'withdrawal' - package 35).
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_approval_kind_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_approval_kind_check CHECK (approval_kind IN (
    'normative_approval','technical_verification','semantic_check',
    'user_acceptance','risk_acceptance','deferral','conflict_resolution',
    'revocation','withdrawal'
));

-- 3. Add optional rationale column to revision_links (package 44).
ALTER TABLE revision_links ADD COLUMN IF NOT EXISTS rationale text NULL;
ALTER TABLE revision_links DROP CONSTRAINT IF EXISTS revision_links_rationale_check;
ALTER TABLE revision_links ADD CONSTRAINT revision_links_rationale_check
    CHECK (rationale IS NULL OR length(rationale) BETWEEN 1 AND 2000);

-- 4. Update approval trigger function: allow withdrawal on the current revision (head).
CREATE OR REPLACE FUNCTION require_current_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    head integer;
BEGIN
    IF NEW.approval_kind = 'withdrawal' THEN
        SELECT head_rev INTO head FROM entities
        WHERE project_id = NEW.project_id AND id = NEW.entity_id FOR UPDATE;
        IF head IS NULL OR NEW.rev <> head THEN
            RAISE EXCEPTION 'withdrawal must refer to the current revision';
        END IF;
    ELSIF NEW.approval_kind <> 'revocation' THEN
        SELECT head_rev INTO head FROM entities
        WHERE project_id = NEW.project_id AND id = NEW.entity_id FOR UPDATE;
        IF head IS NULL OR NEW.rev <> head THEN
            RAISE EXCEPTION 'approval must refer to the current revision';
        END IF;
    ELSE
        IF NEW.revokes_event_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM approvals a
            WHERE a.event_id = NEW.revokes_event_id
              AND a.project_id = NEW.project_id
              AND a.entity_id = NEW.entity_id
              AND a.rev = NEW.rev
              AND a.approval_kind <> 'revocation'
        ) THEN
            RAISE EXCEPTION 'revocation must target a non-revocation approval event on the same revision';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS current_approval ON approvals;
CREATE TRIGGER current_approval BEFORE INSERT ON approvals
FOR EACH ROW EXECUTE FUNCTION require_current_approval();

COMMIT;
