-- Additive migration 001: extend entities.kind CHECK constraint with 'decision' and 'task'.
-- Idempotent and safe for existing rows (only widens the allowed set of kinds).
-- Rollback (only when no 'decision' or 'task' rows exist):
--   BEGIN;
--   ALTER TABLE entities DROP CONSTRAINT IF EXISTS entities_kind_check;
--   ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN (
--       'source','intent','term','requirement','evidence_ref',
--       'check_action','check_result','evidence'
--   ));
--   COMMIT;

BEGIN;

ALTER TABLE entities DROP CONSTRAINT IF EXISTS entities_kind_check;
ALTER TABLE entities ADD CONSTRAINT entities_kind_check CHECK (kind IN (
    'source','intent','term','requirement','evidence_ref',
    'check_action','check_result','evidence','decision','task'
));

COMMIT;
