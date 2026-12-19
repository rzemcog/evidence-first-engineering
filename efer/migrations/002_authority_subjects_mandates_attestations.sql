-- Additive migration 002: authority subjects, credentials, mandates, and typed approval/attestation events.
-- Strictly idempotent and safe to re-run on an already migrated database.

BEGIN;

-- 1. Extend entities.kind CHECK constraint to 13 values.
ALTER TABLE entities DROP CONSTRAINT IF EXISTS entities_kind_check;
ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN (
    'source','intent','term','requirement','evidence_ref',
    'check_action','check_result','evidence','decision','task',
    'policy','acceptance_criterion','evidence_obligation'
));

-- 2. Create subjects, subject_credentials, and mandates tables.
CREATE TABLE IF NOT EXISTS subjects (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('human_owner', 'agent', 'service', 'verifier')),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
    active boolean NOT NULL DEFAULT true,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subject_credentials (
    id uuid PRIMARY KEY,
    subject_id uuid NOT NULL REFERENCES subjects(id),
    token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    channel text NOT NULL CHECK (channel IN ('owner_web_ui', 'owner_cli', 'mcp', 'api_service')),
    expires_at timestamptz NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS subject_credentials_subject_idx
    ON subject_credentials (subject_id);

CREATE TABLE IF NOT EXISTS mandates (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects(id),
    subject_id uuid NOT NULL REFERENCES subjects(id),
    operation text NOT NULL CHECK (operation IN (
        'technical_verification', 'semantic_check', 'user_acceptance'
    )),
    target_kind text NOT NULL CHECK (target_kind IN (
        'source','intent','term','requirement','evidence_ref',
        'check_action','check_result','evidence','decision','task',
        'policy','acceptance_criterion','evidence_obligation'
    )),
    authority_basis_entity_id uuid NULL,
    authority_basis_rev integer NULL,
    granted_by_subject_id uuid NULL REFERENCES subjects(id),
    expires_at timestamptz NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT mandates_authority_basis_pair_check
        CHECK ((authority_basis_entity_id IS NULL) = (authority_basis_rev IS NULL)),
    CONSTRAINT mandates_authority_basis_rev_check
        CHECK (authority_basis_rev IS NULL OR authority_basis_rev > 0),
    CONSTRAINT mandates_authority_basis_fkey
        FOREIGN KEY (project_id, authority_basis_entity_id, authority_basis_rev)
        REFERENCES revisions(project_id, entity_id, rev)
);

CREATE INDEX IF NOT EXISTS mandates_lookup_idx
    ON mandates (project_id, subject_id, operation, target_kind);

-- 3. Backward-compatibly evolve approvals into an append-only event log.
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS event_id uuid;
UPDATE approvals SET event_id = gen_random_uuid() WHERE event_id IS NULL;
ALTER TABLE approvals ALTER COLUMN event_id SET DEFAULT gen_random_uuid();
ALTER TABLE approvals ALTER COLUMN event_id SET NOT NULL;

ALTER TABLE approvals ADD COLUMN IF NOT EXISTS approval_kind text NOT NULL DEFAULT 'normative_approval';
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS subject_id uuid NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS authority_basis_entity_id uuid NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS authority_basis_rev integer NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS revokes_event_id uuid NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS reason text NULL;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'legacy';
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Replace legacy PRIMARY KEY (project_id, entity_id, rev) with PRIMARY KEY (event_id) idempotently.
DO $$
DECLARE
    pk_name text;
    pk_cols text[];
BEGIN
    SELECT c.conname,
           array_agg(a.attname::text ORDER BY k.ord)
      INTO pk_name, pk_cols
      FROM pg_constraint c
      JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
     WHERE c.conrelid = 'public.approvals'::regclass
       AND c.contype = 'p'
     GROUP BY c.conname;

    IF pk_name IS NOT NULL AND pk_cols IS DISTINCT FROM ARRAY['event_id'] THEN
        EXECUTE format('ALTER TABLE approvals DROP CONSTRAINT %I', pk_name);
        pk_name := NULL;
    END IF;

    IF pk_name IS NULL THEN
        ALTER TABLE approvals ADD CONSTRAINT approvals_pkey PRIMARY KEY (event_id);
    END IF;
END;
$$;

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_approval_kind_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_approval_kind_check CHECK (approval_kind IN (
    'normative_approval','technical_verification','semantic_check',
    'user_acceptance','risk_acceptance','deferral','conflict_resolution','revocation'
));

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_channel_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_channel_check CHECK (channel IN (
    'legacy','owner_web_ui','owner_cli','mcp','api_service'
));

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_subject_id_fkey;
ALTER TABLE approvals ADD CONSTRAINT approvals_subject_id_fkey
    FOREIGN KEY (subject_id) REFERENCES subjects(id);

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_authority_basis_pair_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_authority_basis_pair_check
    CHECK ((authority_basis_entity_id IS NULL) = (authority_basis_rev IS NULL));

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_authority_basis_rev_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_authority_basis_rev_check
    CHECK (authority_basis_rev IS NULL OR authority_basis_rev > 0);

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_authority_basis_fkey;
ALTER TABLE approvals ADD CONSTRAINT approvals_authority_basis_fkey
    FOREIGN KEY (project_id, authority_basis_entity_id, authority_basis_rev)
    REFERENCES revisions(project_id, entity_id, rev);

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_revokes_event_id_fkey;
ALTER TABLE approvals ADD CONSTRAINT approvals_revokes_event_id_fkey
    FOREIGN KEY (revokes_event_id) REFERENCES approvals(event_id);

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_revocation_target_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_revocation_target_check
    CHECK ((approval_kind = 'revocation') = (revokes_event_id IS NOT NULL));

CREATE INDEX IF NOT EXISTS approvals_entity_rev_idx
    ON approvals (project_id, entity_id, rev);
CREATE INDEX IF NOT EXISTS approvals_revokes_idx
    ON approvals (revokes_event_id) WHERE revokes_event_id IS NOT NULL;

-- 4. Update approval trigger function to allow revocations targeting an earlier event.
CREATE OR REPLACE FUNCTION require_current_approval() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    head integer;
BEGIN
    IF NEW.approval_kind <> 'revocation' THEN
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

-- 5. Enable and force RLS on mandates with the same project_scope policy as entities/approvals.
ALTER TABLE mandates ENABLE ROW LEVEL SECURITY;
ALTER TABLE mandates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS project_scope ON mandates;
CREATE POLICY project_scope ON mandates TO efer_app
USING (project_id = NULLIF(current_setting('efer.project_id', true), '')::uuid)
WITH CHECK (project_id = NULLIF(current_setting('efer.project_id', true), '')::uuid);

-- 6. Least-privilege grants (append-only: no UPDATE or DELETE).
GRANT SELECT, INSERT ON subjects, subject_credentials, mandates TO efer_app;

COMMIT;
