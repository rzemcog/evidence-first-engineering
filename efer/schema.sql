CREATE TABLE projects (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200)
);
CREATE TABLE entities (
    project_id uuid NOT NULL REFERENCES projects(id),
    id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN (
        'source','intent','term','requirement','evidence_ref',
        'check_action','check_result','evidence','decision','task',
        'policy','acceptance_criterion','evidence_obligation','idea'
    )),
    head_rev integer NOT NULL DEFAULT 0 CHECK (head_rev >= 0),
    PRIMARY KEY (project_id, id)
);
CREATE TABLE revisions (
    project_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    rev integer NOT NULL CHECK (rev > 0),
    payload text NOT NULL,
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    PRIMARY KEY (project_id, entity_id, rev),
    UNIQUE (project_id, entity_id, rev, digest),
    FOREIGN KEY (project_id, entity_id) REFERENCES entities(project_id, id)
);
CREATE TABLE revision_links (
    project_id uuid NOT NULL,
    from_id uuid NOT NULL,
    from_rev integer NOT NULL,
    to_id uuid NOT NULL,
    to_rev integer NOT NULL,
    rel_type text NOT NULL CHECK (length(rel_type) BETWEEN 1 AND 100),
    rationale text NULL CHECK (rationale IS NULL OR length(rationale) BETWEEN 1 AND 2000),
    PRIMARY KEY (project_id, from_id, from_rev, to_id, to_rev, rel_type),
    FOREIGN KEY (project_id, from_id, from_rev)
        REFERENCES revisions(project_id, entity_id, rev),
    FOREIGN KEY (project_id, to_id, to_rev)
        REFERENCES revisions(project_id, entity_id, rev)
);
CREATE TABLE subjects (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('human_owner', 'agent', 'service', 'verifier')),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
    username text NULL UNIQUE,
    password_hash text NULL,
    active boolean NOT NULL DEFAULT true,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT subjects_username_password_check CHECK (
        username IS NULL OR (
            password_hash IS NOT NULL
            AND length(username) BETWEEN 3 AND 100
        )
    )
);
CREATE TABLE subject_credentials (
    id uuid PRIMARY KEY,
    subject_id uuid NOT NULL REFERENCES subjects(id),
    token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    channel text NOT NULL CHECK (channel IN ('owner_web_ui', 'owner_cli', 'mcp', 'api_service')),
    auth_assurance text NULL,
    expires_at timestamptz NULL,
    revoked_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subject_credentials_subject_idx
    ON subject_credentials (subject_id);
CREATE TABLE mandates (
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
CREATE INDEX mandates_lookup_idx
    ON mandates (project_id, subject_id, operation, target_kind);
CREATE TABLE approvals (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    rev integer NOT NULL,
    digest text NOT NULL,
    asserted_by text NOT NULL CHECK (length(asserted_by) BETWEEN 1 AND 200),
    approval_kind text NOT NULL DEFAULT 'normative_approval' CHECK (approval_kind IN (
        'normative_approval','technical_verification','semantic_check',
        'user_acceptance','risk_acceptance','deferral','conflict_resolution',
        'revocation','withdrawal'
    )),
    subject_id uuid NULL REFERENCES subjects(id),
    authority_basis_entity_id uuid NULL,
    authority_basis_rev integer NULL,
    revokes_event_id uuid NULL REFERENCES approvals(event_id),
    reason text NULL,
    channel text NOT NULL DEFAULT 'legacy' CHECK (channel IN (
        'legacy','owner_web_ui','owner_cli','mcp','api_service'
    )),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT approvals_authority_basis_pair_check
        CHECK ((authority_basis_entity_id IS NULL) = (authority_basis_rev IS NULL)),
    CONSTRAINT approvals_authority_basis_rev_check
        CHECK (authority_basis_rev IS NULL OR authority_basis_rev > 0),
    CONSTRAINT approvals_authority_basis_fkey
        FOREIGN KEY (project_id, authority_basis_entity_id, authority_basis_rev)
        REFERENCES revisions(project_id, entity_id, rev),
    CONSTRAINT approvals_revocation_target_check
        CHECK ((approval_kind = 'revocation') = (revokes_event_id IS NOT NULL)),
    FOREIGN KEY (project_id, entity_id, rev, digest)
        REFERENCES revisions(project_id, entity_id, rev, digest)
);
CREATE INDEX approvals_entity_rev_idx
    ON approvals (project_id, entity_id, rev);
CREATE INDEX approvals_revokes_idx
    ON approvals (revokes_event_id) WHERE revokes_event_id IS NOT NULL;
CREATE TABLE task_events (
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
CREATE INDEX task_events_task_created_idx
    ON task_events (project_id, task_entity_id, created_at);
CREATE INDEX task_events_task_attempt_idx
    ON task_events (project_id, task_entity_id, attempt_no);
-- The API role cannot mutate revisions, links, approvals, task_events or authority records after creation.
CREATE FUNCTION require_unpublished_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM entities
        WHERE project_id = NEW.project_id AND id = NEW.from_id
        AND head_rev = NEW.from_rev - 1
    ) THEN
        RAISE EXCEPTION 'links can only be inserted for an unpublished next revision';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER unpublished_link BEFORE INSERT ON revision_links
FOR EACH ROW EXECUTE FUNCTION require_unpublished_link();

-- Publish only consecutive revisions; the API performs both steps atomically.
CREATE FUNCTION require_next_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE head integer;
BEGIN
    SELECT head_rev INTO head FROM entities
    WHERE project_id=NEW.project_id AND id=NEW.entity_id FOR UPDATE;
    IF head IS NULL OR NEW.rev <> head + 1 THEN
        RAISE EXCEPTION 'revision must follow the current head';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER next_revision BEFORE INSERT ON revisions
FOR EACH ROW EXECUTE FUNCTION require_next_revision();

CREATE FUNCTION require_head_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.head_rev <> 0 THEN
            RAISE EXCEPTION 'new entity must start at revision zero';
        END IF;
    ELSIF NEW.head_rev <> OLD.head_rev + 1 OR NOT EXISTS (
        SELECT 1 FROM revisions WHERE project_id=NEW.project_id
        AND entity_id=NEW.id AND rev=NEW.head_rev
    ) THEN
        RAISE EXCEPTION 'head must advance to the next existing revision';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER head_transition BEFORE INSERT OR UPDATE OF head_rev ON entities
FOR EACH ROW EXECUTE FUNCTION require_head_transition();

CREATE FUNCTION require_current_approval() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER current_approval BEFORE INSERT ON approvals
FOR EACH ROW EXECUTE FUNCTION require_current_approval();

CREATE FUNCTION enforce_task_event_rules() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER task_event_rules BEFORE INSERT ON task_events
FOR EACH ROW EXECUTE FUNCTION enforce_task_event_rules();

-- Every operation on a project-owned table must set a transaction-local scope.
DO $$
DECLARE table_name text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY['entities','revisions','revision_links','approvals','mandates','task_events']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
        EXECUTE format(
            'CREATE POLICY project_scope ON %I TO efer_app
            USING (project_id = NULLIF(current_setting(''efer.project_id'', true), '''')::uuid)
            WITH CHECK (project_id = NULLIF(current_setting(''efer.project_id'', true), '''')::uuid)',
            table_name
        );
    END LOOP;
END;
$$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO efer_app;
GRANT SELECT, INSERT ON projects, entities, revisions, revision_links, approvals, subjects, subject_credentials, mandates, task_events TO efer_app;
GRANT UPDATE (head_rev) ON entities TO efer_app;
