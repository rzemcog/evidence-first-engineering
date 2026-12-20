"""Experimental EFER HTTP service with subject authentication, PEP/PDP authorization, and owner UI."""

import hashlib
import hmac
import html
import json
import os
import re
import secrets
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import parse_qs, quote
from uuid import UUID, uuid4

import psycopg
from fastapi import FastAPI, HTTPException, Request as FastAPIRequest
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from psycopg import errors
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints

from ears_validator import validate_ears

app = FastAPI(title="EFER", version="0.2.0", description="Experimental, non-normative registry")
Kind = Literal[
    "source", "intent", "term", "requirement", "evidence_ref",
    "check_action", "check_result", "evidence", "decision", "task",
    "policy", "acceptance_criterion", "evidence_obligation", "idea",
]
ApprovalKind = Literal[
    "normative_approval",
    "technical_verification",
    "semantic_check",
    "user_acceptance",
    "risk_acceptance",
    "deferral",
    "conflict_resolution",
    "revocation",
    "withdrawal",
]
OWNER_ONLY_OPS = frozenset({
    "normative_approval",
    "risk_acceptance",
    "deferral",
    "conflict_resolution",
    "revocation",
    "withdrawal",
})
IDEA_STATUSES = frozenset({"captured", "exploring", "promoted", "parked", "discarded"})
DELEGABLE_OPS = frozenset({
    "technical_verification",
    "semantic_check",
    "user_acceptance",
})
TRUSTED_OWNER_CHANNELS = frozenset({"owner_web_ui", "owner_cli"})
NORMATIVE_APPROVAL_KINDS = ("normative_approval", "conflict_resolution")
OWNER_SESSION_COOKIE = "efer_owner_session"
PASSWORD_HASH_ITERATIONS = 260_000
OWNER_SETUP_LOCK_ID = 734021901
TaskEventState = Literal[
    "planned", "running", "completed", "failed",
    "cancelled", "deferred", "paused_policy_change", "rejected",
]
EXTERNAL_SOURCE_KEYS = ("url", "uri", "external_url", "locator")
CRITERION_REF_KINDS = frozenset({
    "acceptance_criterion", "evidence_obligation",
    "check_action", "check_result", "evidence",
})
CRITERION_REF_RE = re.compile(r"^[^@#\s]+@[1-9][0-9]*#[^#\s]+$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Relation = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Rationale = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


@dataclass(frozen=True)
class Principal:
    subject_id: UUID
    kind: str
    display_name: str
    channel: str
    credential_id: UUID


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectRequest(Request):
    name: Name


class Link(Request):
    target_id: UUID
    target_rev: int = Field(gt=0)
    rel_type: Relation
    rationale: Rationale | None = None


class RevisionRequest(Request):
    base_rev: int = Field(ge=0)
    content: dict[str, JsonValue]
    provenance: dict[str, JsonValue]
    normative_status: Name | None = None
    links: list[Link] = Field(default_factory=list)


class EntityRequest(RevisionRequest):
    id: UUID = Field(default_factory=uuid4)
    kind: Kind


class ApprovalRequest(Request):
    rev: int = Field(gt=0)
    digest: Digest
    asserted_by: Name | None = None
    approval_kind: ApprovalKind = "normative_approval"
    reason: str | None = Field(default=None, max_length=2000)
    authority_basis_entity_id: UUID | None = None
    authority_basis_rev: int | None = Field(default=None, gt=0)
    revokes_event_id: UUID | None = None


class TaskEventRequest(Request):
    task_rev: int = Field(gt=0)
    attempt_no: int = Field(gt=0)
    state: TaskEventState
    reason: str | None = Field(default=None, max_length=2000)
    policy_entity_id: UUID | None = None
    policy_rev: int | None = Field(default=None, gt=0)
    evidence_refs: list[JsonValue] = Field(default_factory=list)


class PolicyImpactRequest(Request):
    new_rev: int = Field(gt=0)
    apply_pause: bool = False
    reason: str | None = Field(default=None, max_length=2000)


class EarsValidateRequest(Request):
    text: str = Field(max_length=10000)
    language: str = "ru"
    profile_version: str = "1.0"
    target: str | None = Field(default=None, max_length=500)


@contextmanager
def transaction(project_id: UUID | None = None, readonly: bool = False):
    with psycopg.connect(row_factory=dict_row) as conn:
        with conn.transaction():
            if readonly:
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            if project_id is not None:
                conn.execute("SELECT set_config('efer.project_id', %s, true)", (str(project_id),))
                if not conn.execute("SELECT 1 FROM projects WHERE id=%s", (project_id,)).fetchone():
                    raise HTTPException(404, "Project not found")
            yield conn


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        PASSWORD_HASH_ITERATIONS,
    )
    return f"pbkdf2_sha256${PASSWORD_HASH_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not stored_hash or not password:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    try:
        iterations = int(parts[1])
        salt = bytes.fromhex(parts[2])
        expected = bytes.fromhex(parts[3])
    except ValueError:
        return False
    if iterations <= 0 or not salt or not expected:
        return False
    actual = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        iterations,
    )
    return hmac.compare_digest(actual, expected)


def cookie_secure() -> bool:
    return os.environ.get("EFER_COOKIE_SECURE") == "1"


def csrf_token_for(session_token: str) -> str:
    return hmac.new(
        session_token.encode("utf-8"),
        b"efer-owner-csrf-v1",
        hashlib.sha256,
    ).hexdigest()


def extract_token(request: FastAPIRequest) -> str | None:
    auth = request.headers.get("authorization")
    if auth:
        parts = auth.split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
            return parts[1].strip()
    cookie_token = request.cookies.get(OWNER_SESSION_COOKIE)
    if cookie_token and cookie_token.strip():
        return cookie_token.strip()
    return None


def resolve_principal(conn, raw_token: str | None) -> Principal | None:
    if not raw_token:
        return None
    token_hash = sha256(raw_token)
    row = conn.execute(
        """SELECT s.id AS subject_id, s.kind, s.display_name,
                  c.channel, c.id AS credential_id
           FROM subject_credentials c
           JOIN subjects s ON s.id = c.subject_id
           WHERE c.token_hash = %s
             AND c.revoked_at IS NULL
             AND (c.expires_at IS NULL OR c.expires_at > now())
             AND s.active = true
             AND s.revoked_at IS NULL""",
        (token_hash,),
    ).fetchone()
    if not row:
        return None
    return Principal(
        subject_id=row["subject_id"],
        kind=row["kind"],
        display_name=row["display_name"],
        channel=row["channel"],
        credential_id=row["credential_id"],
    )


def evaluate_policy(
    conn,
    project_id: UUID,
    principal: Principal | None,
    operation: str,
    target_kind: str,
) -> None:
    if operation in OWNER_ONLY_OPS or (operation == "write_entity" and target_kind == "policy"):
        if (
            principal is None
            or principal.kind != "human_owner"
            or principal.channel not in TRUSTED_OWNER_CHANNELS
        ):
            raise HTTPException(
                403,
                "Operation requires an authenticated human_owner on a trusted owner channel",
            )
        return
    if operation in DELEGABLE_OPS:
        if principal is None:
            raise HTTPException(403, "Authentication required for attestation operation")
        if principal.kind == "human_owner" and principal.channel in TRUSTED_OWNER_CHANNELS:
            return
        mandate = conn.execute(
            """SELECT 1 FROM mandates
               WHERE project_id = %s
                 AND subject_id = %s
                 AND operation = %s
                 AND target_kind = %s
                 AND revoked_at IS NULL
                 AND (expires_at IS NULL OR expires_at > now())
               LIMIT 1""",
            (project_id, principal.subject_id, operation, target_kind),
        ).fetchone()
        if not mandate:
            raise HTTPException(
                403,
                "Subject lacks an active mandate for this operation and target kind",
            )
        return
    if operation == "write_entity":
        return
    raise HTTPException(403, "Operation denied by policy")


def read_entity(conn, project_id, entity_id, lock=False):
    query = "SELECT * FROM entities WHERE project_id=%s AND id=%s"
    if lock:
        query += " FOR UPDATE"
    row = conn.execute(query, (project_id, entity_id)).fetchone()
    if not row:
        raise HTTPException(404, "Entity not found in project")
    return row


def read_revision(conn, project_id, entity_id, rev):
    row = conn.execute(
        """SELECT rev, payload, digest FROM revisions
        WHERE project_id=%s AND entity_id=%s AND rev=%s""",
        (project_id, entity_id, rev),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Revision not found in project")
    return row


def revision_view(row):
    return {"rev": row["rev"], "digest": row["digest"], **json.loads(row["payload"])}


def normalize_links(request):
    links = sorted(
        (link.model_dump(mode="json", exclude_none=True) for link in request.links),
        key=lambda link: (link["target_id"], link["target_rev"], link["rel_type"]),
    )
    if len({(l["target_id"], l["target_rev"], l["rel_type"]) for l in links}) != len(links):
        raise HTTPException(422, "Duplicate link")
    return links


def _non_empty_str(value) -> str | None:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def validate_external_provenance(kind: str, content: dict, provenance: dict) -> None:
    if kind not in ("source", "evidence_ref"):
        return
    has_external_in_content = any(
        _non_empty_str(content.get(key)) is not None for key in EXTERNAL_SOURCE_KEYS
    )
    is_external_origin = provenance.get("origin_type") == "external"
    if not (has_external_in_content or is_external_origin):
        return
    if _non_empty_str(provenance.get("origin_type")) is None:
        raise HTTPException(
            422,
            "External source/evidence_ref requires provenance.origin_type",
        )
    has_locator = any(
        _non_empty_str(provenance.get(key)) is not None for key in ("locator", "uri", "url")
    )
    if not has_locator:
        raise HTTPException(
            422,
            "External source/evidence_ref requires provenance.locator (or uri/url)",
        )
    if _non_empty_str(provenance.get("captured_at")) is None:
        raise HTTPException(
            422,
            "External source/evidence_ref requires provenance.captured_at",
        )
    digest_val = provenance.get("sha256")
    has_sha256 = isinstance(digest_val, str) and bool(HEX64_RE.fullmatch(digest_val))
    has_gap = (
        _non_empty_str(provenance.get("gap_reason")) is not None
        or _non_empty_str(provenance.get("unknown_reason")) is not None
    )
    if not (has_sha256 or has_gap):
        raise HTTPException(
            422,
            "External source/evidence_ref requires provenance.sha256 (64-hex) or provenance.gap_reason/unknown_reason",
        )


def validate_task_categories(kind: str, content: dict) -> None:
    if kind != "task":
        return
    if "category" in content and content["category"] is not None:
        if _non_empty_str(content["category"]) is None:
            raise HTTPException(422, "task content.category must be a non-empty string")
    if "categories" in content and content["categories"] is not None:
        cats = content["categories"]
        if not isinstance(cats, list) or any(_non_empty_str(item) is None for item in cats):
            raise HTTPException(422, "task content.categories must be a list of non-empty strings")


def validate_criterion_ref(kind: str, content: dict) -> None:
    if kind not in CRITERION_REF_KINDS:
        return
    if "criterion_ref" in content and content["criterion_ref"] is not None:
        ref = content["criterion_ref"]
        if not isinstance(ref, str) or not CRITERION_REF_RE.fullmatch(ref):
            raise HTTPException(
                422,
                "Invalid criterion_ref format; expected <procedure_id>@<rev>#<criterion_id>",
            )


def validate_idea_status(kind: str, content: dict) -> None:
    if kind != "idea":
        return
    if "idea_status" in content and content["idea_status"] is not None:
        val = content["idea_status"]
        if not isinstance(val, str) or val not in IDEA_STATUSES:
            raise HTTPException(
                422,
                "Invalid idea_status; expected one of: captured, exploring, promoted, parked, discarded",
            )


def _compute_normative_force(
    conn,
    project_id: UUID,
    entity_id: UUID,
    head_rev: int,
    approved_rev: int | None,
) -> str:
    revs_to_check = [head_rev]
    if approved_rev is not None and approved_rev not in revs_to_check:
        revs_to_check.append(approved_rev)
    withdrawn = conn.execute(
        """SELECT 1 FROM approvals a
           WHERE a.project_id = %s
             AND a.entity_id = %s
             AND a.rev = ANY(%s)
             AND a.approval_kind = 'withdrawal'
             AND NOT EXISTS (
                 SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
             )
           LIMIT 1""",
        (project_id, entity_id, revs_to_check),
    ).fetchone()
    if withdrawn:
        return "withdrawn"
    if approved_rev is not None:
        return "active"
    return "draft"


def extract_task_categories(content: dict | None) -> list[str]:
    if not isinstance(content, dict):
        return []
    result: list[str] = []
    seen: set[str] = set()
    single = _non_empty_str(content.get("category"))
    if single is not None and single not in seen:
        seen.add(single)
        result.append(single)
    multi = content.get("categories")
    if isinstance(multi, list):
        for item in multi:
            cleaned = _non_empty_str(item)
            if cleaned is not None and cleaned not in seen:
                seen.add(cleaned)
                result.append(cleaned)
    return result


def append_revision(conn, entity, request):
    project_id, entity_id, head = entity["project_id"], entity["id"], entity["head_rev"]
    if request.base_rev != head:
        raise HTTPException(409, {"code": "stale_base", "current_rev": head})
    validate_external_provenance(entity["kind"], request.content, request.provenance)
    validate_task_categories(entity["kind"], request.content)
    validate_criterion_ref(entity["kind"], request.content)
    validate_idea_status(entity["kind"], request.content)
    rev = head + 1
    links = normalize_links(request)
    for link in links:
        if not conn.execute(
            "SELECT 1 FROM revisions WHERE project_id=%s AND entity_id=%s AND rev=%s",
            (project_id, link["target_id"], link["target_rev"]),
        ).fetchone():
            raise HTTPException(409, "Link target revision not found in project")
    payload = {
        "project_id": str(project_id),
        "entity_id": str(entity_id),
        "kind": entity["kind"],
        "rev": rev,
        "base_rev": head,
        "content": request.content,
        "provenance": request.provenance,
        "normative_status": request.normative_status,
        "links": links,
    }
    try:
        serialized = canonical(payload)
        digest = sha256(serialized)
    except (ValueError, UnicodeError) as exc:
        raise HTTPException(422, "Content must be finite UTF-8 JSON") from exc
    conn.execute(
        "INSERT INTO revisions (project_id, entity_id, rev, payload, digest) VALUES (%s,%s,%s,%s,%s)",
        (project_id, entity_id, rev, serialized, digest),
    )
    for link in links:
        conn.execute(
            """INSERT INTO revision_links (project_id,from_id,from_rev,to_id,to_rev,rel_type,rationale)
            VALUES (%s,%s,%s,%s,%s,%s,%s)""",
            (project_id, entity_id, rev, link["target_id"], link["target_rev"], link["rel_type"], link.get("rationale")),
        )
    conn.execute(
        "UPDATE entities SET head_rev=%s WHERE project_id=%s AND id=%s",
        (rev, project_id, entity_id),
    )
    return {**payload, "digest": digest}


def extract_title(content: dict | None, fallback: str) -> str:
    if isinstance(content, dict):
        for field in ("title", "name", "term", "text", "statement", "description"):
            val = content.get(field)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return fallback


def record_approval(
    conn,
    project_id: UUID,
    entity_id: UUID,
    principal: Principal,
    *,
    rev: int,
    digest: str,
    approval_kind: str,
    asserted_by: str | None = None,
    reason: str | None = None,
    authority_basis_entity_id: UUID | None = None,
    authority_basis_rev: int | None = None,
    revokes_event_id: UUID | None = None,
):
    entity = read_entity(conn, project_id, entity_id, lock=True)
    evaluate_policy(conn, project_id, principal, approval_kind, entity["kind"])

    if (authority_basis_entity_id is None) != (authority_basis_rev is None):
        raise HTTPException(
            422,
            "authority_basis_entity_id and authority_basis_rev must be provided together",
        )
    if (approval_kind == "revocation") != (revokes_event_id is not None):
        raise HTTPException(
            422,
            "revokes_event_id is required if and only if approval_kind is 'revocation'",
        )
    if authority_basis_entity_id is not None:
        if not conn.execute(
            "SELECT 1 FROM revisions WHERE project_id=%s AND entity_id=%s AND rev=%s",
            (project_id, authority_basis_entity_id, authority_basis_rev),
        ).fetchone():
            raise HTTPException(409, "Authority basis revision not found in project")

    revision = read_revision(conn, project_id, entity_id, rev)
    if revision["digest"] != digest or sha256(revision["payload"]) != digest:
        raise HTTPException(409, "Revision digest mismatch")

    if approval_kind == "revocation":
        target = conn.execute(
            """SELECT event_id, project_id, entity_id, rev, digest, approval_kind
               FROM approvals
               WHERE event_id = %s AND project_id = %s AND entity_id = %s AND rev = %s""",
            (revokes_event_id, project_id, entity_id, rev),
        ).fetchone()
        if not target or target["approval_kind"] == "revocation":
            raise HTTPException(404, "Target approval event not found on this revision")
        if target["digest"] != digest:
            raise HTTPException(409, "Target approval digest mismatch")
        already_revoked = conn.execute(
            "SELECT 1 FROM approvals WHERE revokes_event_id = %s LIMIT 1",
            (revokes_event_id,),
        ).fetchone()
        if already_revoked:
            raise HTTPException(409, "Approval event already revoked")
    else:
        if rev != entity["head_rev"]:
            raise HTTPException(409, {"code": "stale_approval", "current_rev": entity["head_rev"]})
        duplicate = conn.execute(
            """SELECT 1 FROM approvals a
               WHERE a.project_id = %s
                 AND a.entity_id = %s
                 AND a.rev = %s
                 AND a.approval_kind = %s
                 AND NOT EXISTS (
                     SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                 )
               LIMIT 1""",
            (project_id, entity_id, rev, approval_kind),
        ).fetchone()
        if duplicate:
            raise HTTPException(409, "Revision already has an active approval of this kind")

    clean_reason = reason.strip() if isinstance(reason, str) and reason.strip() else None
    actor_name = asserted_by or principal.display_name
    return conn.execute(
        """INSERT INTO approvals (
               project_id, entity_id, rev, digest, asserted_by,
               approval_kind, subject_id, authority_basis_entity_id,
               authority_basis_rev, revokes_event_id, reason, channel
           )
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
           RETURNING event_id, rev, digest, asserted_by, approval_kind,
                     subject_id, authority_basis_entity_id, authority_basis_rev,
                     revokes_event_id, reason, channel, created_at""",
        (
            project_id,
            entity_id,
            rev,
            digest,
            actor_name,
            approval_kind,
            principal.subject_id,
            authority_basis_entity_id,
            authority_basis_rev,
            revokes_event_id,
            clean_reason,
            principal.channel,
        ),
    ).fetchone()


@app.get("/health")
def health():
    with transaction(readonly=True) as conn:
        conn.execute("SELECT count(*) FROM projects").fetchone()
    return {"status": "ok"}


@app.post("/projects", status_code=201)
def register_project(request: ProjectRequest):
    project_id = uuid4()
    with transaction() as conn:
        conn.execute("INSERT INTO projects (id,name) VALUES (%s,%s)", (project_id, request.name))
    return {"id": project_id, "name": request.name}


@app.get("/projects")
def list_projects():
    with transaction(readonly=True) as conn:
        return conn.execute("SELECT id,name FROM projects ORDER BY id").fetchall()


@app.post("/projects/{project_id}/entities", status_code=201)
def create_entity(project_id: UUID, request: EntityRequest, http_request: FastAPIRequest):
    if request.base_rev != 0:
        raise HTTPException(409, "New entity requires base_rev=0")
    token = extract_token(http_request)
    try:
        with transaction(project_id) as conn:
            principal = resolve_principal(conn, token)
            evaluate_policy(conn, project_id, principal, "write_entity", request.kind)
            entity = conn.execute(
                "INSERT INTO entities (project_id,id,kind) VALUES (%s,%s,%s) RETURNING *",
                (project_id, request.id, request.kind),
            ).fetchone()
            return append_revision(conn, entity, request)
    except errors.UniqueViolation as exc:
        raise HTTPException(409, "Entity ID already exists in project") from exc


@app.post("/projects/{project_id}/entities/{entity_id}/revisions", status_code=201)
def create_revision(
    project_id: UUID,
    entity_id: UUID,
    request: RevisionRequest,
    http_request: FastAPIRequest,
):
    token = extract_token(http_request)
    with transaction(project_id) as conn:
        principal = resolve_principal(conn, token)
        entity = read_entity(conn, project_id, entity_id, lock=True)
        evaluate_policy(conn, project_id, principal, "write_entity", entity["kind"])
        return append_revision(conn, entity, request)


def _extract_entity_summary_fields(content: dict | None) -> tuple[str | None, str | None]:
    if not isinstance(content, dict):
        return None, None
    key_val = _non_empty_str(content.get("public_key")) or _non_empty_str(content.get("key"))
    title_val = (
        _non_empty_str(content.get("title"))
        or _non_empty_str(content.get("term"))
        or _non_empty_str(content.get("name"))
    )
    if title_val is None:
        raw_text = _non_empty_str(content.get("statement")) or _non_empty_str(content.get("text"))
        if raw_text is not None:
            title_val = raw_text[:120].strip() or None
    return key_val, title_val


@app.get("/projects/{project_id}/entities")
def list_entities(project_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        rows = conn.execute(
            """SELECT e.id, e.kind, e.head_rev,
                (SELECT max(a.rev) FROM approvals a
                 WHERE a.project_id = e.project_id
                   AND a.entity_id = e.id
                   AND a.approval_kind IN ('normative_approval','conflict_resolution')
                   AND NOT EXISTS (
                       SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                   )) AS approved_rev,
                r.payload
            FROM entities e
            LEFT JOIN revisions r
              ON (r.project_id, r.entity_id, r.rev) = (e.project_id, e.id, e.head_rev)
            WHERE e.project_id=%s
            ORDER BY e.id""",
            (project_id,),
        ).fetchall()
        result = []
        for row in rows:
            payload = json.loads(row["payload"]) if row["payload"] else {}
            key_val, title_val = _extract_entity_summary_fields(payload.get("content"))
            result.append({
                "id": row["id"],
                "kind": row["kind"],
                "head_rev": row["head_rev"],
                "approved_rev": row["approved_rev"],
                "normative_status": payload.get("normative_status"),
                "key": key_val,
                "title": title_val,
            })
        return result


@app.get("/projects/{project_id}/entities/{entity_id}")
def get_entity(project_id: UUID, entity_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        entity = read_entity(conn, project_id, entity_id)
        approval = conn.execute(
            """SELECT a.event_id, a.rev, a.digest, a.asserted_by, a.approval_kind,
                      a.subject_id, a.authority_basis_entity_id, a.authority_basis_rev,
                      a.revokes_event_id, a.reason, a.channel, a.created_at
               FROM approvals a
               WHERE a.project_id = %s
                 AND a.entity_id = %s
                 AND a.approval_kind IN ('normative_approval','conflict_resolution')
                 AND NOT EXISTS (
                     SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                 )
               ORDER BY a.rev DESC, a.created_at DESC, a.event_id DESC
               LIMIT 1""",
            (project_id, entity_id),
        ).fetchone()
        events = conn.execute(
            """SELECT a.event_id, a.rev, a.digest, a.asserted_by, a.approval_kind,
                      a.subject_id, a.authority_basis_entity_id, a.authority_basis_rev,
                      a.revokes_event_id, a.reason, a.channel, a.created_at,
                      EXISTS (
                          SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                      ) AS revoked
               FROM approvals a
               WHERE a.project_id = %s AND a.entity_id = %s
               ORDER BY a.created_at ASC, a.rev ASC, a.event_id ASC""",
            (project_id, entity_id),
        ).fetchall()
        approved = None
        approved_rev = None
        if approval:
            approved_rev = approval["rev"]
            approved = revision_view(read_revision(conn, project_id, entity_id, approved_rev))
        has_unapproved_draft = (approved_rev is None) or (entity["head_rev"] > approved_rev)
        normative_force = _compute_normative_force(
            conn, project_id, entity_id, entity["head_rev"], approved_rev
        )
        return {
            "latest": revision_view(read_revision(conn, project_id, entity_id, entity["head_rev"])),
            "approved": approved,
            "approval": approval,
            "approval_events": events,
            "has_unapproved_draft": has_unapproved_draft,
            "normative_force": normative_force,
        }


@app.get("/projects/{project_id}/entities/{entity_id}/revisions")
def list_revisions(project_id: UUID, entity_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        read_entity(conn, project_id, entity_id)
        return conn.execute(
            """SELECT rev,digest,payload::jsonb->>'normative_status' AS normative_status
            FROM revisions WHERE project_id=%s AND entity_id=%s ORDER BY rev""",
            (project_id, entity_id),
        ).fetchall()


@app.get("/projects/{project_id}/entities/{entity_id}/revisions/{rev}")
def get_revision(project_id: UUID, entity_id: UUID, rev: int):
    with transaction(project_id, readonly=True) as conn:
        return revision_view(read_revision(conn, project_id, entity_id, rev))


@app.post("/projects/{project_id}/entities/{entity_id}/approvals", status_code=201)
def approve(
    project_id: UUID,
    entity_id: UUID,
    request: ApprovalRequest,
    http_request: FastAPIRequest,
):
    token = extract_token(http_request)
    with transaction(project_id) as conn:
        principal = resolve_principal(conn, token)
        if principal is None:
            raise HTTPException(403, "Authentication required")
        return record_approval(
            conn,
            project_id,
            entity_id,
            principal,
            rev=request.rev,
            digest=request.digest,
            approval_kind=request.approval_kind,
            asserted_by=request.asserted_by,
            reason=request.reason,
            authority_basis_entity_id=request.authority_basis_entity_id,
            authority_basis_rev=request.authority_basis_rev,
            revokes_event_id=request.revokes_event_id,
        )


@app.get("/projects/{project_id}/check")
def check(project_id: UUID):
    """Report integrity, potential term impacts and open conflicts without altering state."""
    with transaction(project_id, readonly=True) as conn:
        revisions = conn.execute(
            """SELECT r.entity_id,r.rev,r.payload,r.digest,e.kind
            FROM revisions r JOIN entities e ON (e.project_id,e.id)=(r.project_id,r.entity_id)
            WHERE r.project_id=%s ORDER BY r.entity_id,r.rev""",
            (project_id,),
        ).fetchall()
        links = conn.execute(
            """SELECT l.from_id,l.from_rev,l.to_id,l.to_rev,l.rel_type,l.rationale,
                r.rev AS target_exists,e.kind AS target_kind,e.head_rev AS target_head
            FROM revision_links l
            LEFT JOIN revisions r ON (r.project_id,r.entity_id,r.rev)=(l.project_id,l.to_id,l.to_rev)
            LEFT JOIN entities e ON (e.project_id,e.id)=(l.project_id,l.to_id)
            WHERE l.project_id=%s ORDER BY l.from_id,l.from_rev,l.to_id,l.to_rev,l.rel_type""",
            (project_id,),
        ).fetchall()
        entity_rows = conn.execute(
            """SELECT e.id,e.head_rev,
                (SELECT max(a.rev) FROM approvals a
                 WHERE (a.project_id,a.entity_id)=(e.project_id,e.id)
                   AND a.approval_kind IN ('normative_approval','conflict_resolution')
                   AND NOT EXISTS (
                       SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                   )) AS approved_rev
            FROM entities e WHERE e.project_id=%s""",
            (project_id,),
        ).fetchall()
        approval_rows = conn.execute(
            """SELECT a.event_id, a.entity_id, a.rev, a.approval_kind,
                a.digest AS approval_digest,
                r.digest AS revision_digest, r.payload AS revision_payload,
                EXISTS (
                    SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                ) AS revoked
            FROM approvals a LEFT JOIN revisions r
            ON (r.project_id,r.entity_id,r.rev)=(a.project_id,a.entity_id,a.rev)
            WHERE a.project_id=%s ORDER BY a.entity_id,a.rev,a.created_at,a.event_id""",
            (project_id,),
        ).fetchall()
        entity_heads = {row["id"]: row for row in entity_rows}
        link_map = {}
        findings = []
        impacts = []
        valid_approvals = set()
        withdrawn_keys = set()
        conflicts = {}
        for approval in approval_rows:
            if approval["revision_digest"] is None:
                findings.append({"code": "broken_approval", "entity_id": approval["entity_id"],
                                 "rev": approval["rev"]})
            elif (approval["approval_digest"] != approval["revision_digest"]
                  or sha256(approval["revision_payload"]) != approval["approval_digest"]):
                findings.append({"code": "approval_digest_mismatch",
                                 "entity_id": approval["entity_id"], "rev": approval["rev"]})
            elif not approval["revoked"]:
                if approval["approval_kind"] == "withdrawal":
                    withdrawn_keys.add((approval["entity_id"], approval["rev"]))
                elif approval["approval_kind"] in NORMATIVE_APPROVAL_KINDS:
                    valid_approvals.add((approval["entity_id"], approval["rev"]))
        valid_approvals -= withdrawn_keys
        for link in links:
            key = (link["from_id"], link["from_rev"])
            link_entry = {
                "target_id": str(link["to_id"]), "target_rev": link["to_rev"],
                "rel_type": link["rel_type"],
            }
            if link["rationale"] is not None:
                link_entry["rationale"] = link["rationale"]
            link_map.setdefault(key, []).append(link_entry)
            if link["target_exists"] is None:
                findings.append({"code": "broken_link", "entity_id": link["from_id"],
                                 "rev": link["from_rev"], "target_id": link["to_id"]})
            elif link["target_kind"] == "term" and link["to_rev"] != link["target_head"]:
                source = entity_heads[link["from_id"]]
                if link["from_rev"] in (source["head_rev"], source["approved_rev"]):
                    impacts.append({
                        "entity_id": link["from_id"], "rev": link["from_rev"],
                        "term_id": link["to_id"], "pinned_rev": link["to_rev"],
                        "latest_term_rev": link["target_head"],
                        "is_latest": link["from_rev"] == source["head_rev"],
                        "is_approved": link["from_rev"] == source["approved_rev"],
                    })
        revision_keys = {(r["entity_id"], r["rev"]) for r in revisions}
        for entity in entity_rows:
            if (entity["id"], entity["head_rev"]) not in revision_keys:
                findings.append({"code": "broken_head", "entity_id": entity["id"]})
        invalid_keys = {(f["entity_id"], f.get("rev")) for f in findings}
        for row in revisions:
            key = (row["entity_id"], row["rev"])
            codes = []
            payload = None
            if sha256(row["payload"]) != row["digest"]:
                codes.append("digest_mismatch")
            try:
                payload = json.loads(row["payload"])
                if (payload["project_id"], payload["entity_id"], payload["rev"], payload["kind"],
                    payload["base_rev"]) != (
                    str(project_id), str(row["entity_id"]), row["rev"], row["kind"], row["rev"] - 1
                ):
                    codes.append("revision_metadata_mismatch")
                actual_links = sorted(
                    link_map.get(key, []),
                    key=lambda link: (link["target_id"], link["target_rev"], link["rel_type"]),
                )
                if payload["links"] != actual_links:
                    codes.append("link_payload_mismatch")
            except (ValueError, TypeError, KeyError):
                codes.append("invalid_payload")
            if row["rev"] > 1 and (row["entity_id"], row["rev"] - 1) not in revision_keys:
                codes.append("missing_predecessor")
            findings.extend({"code": code, "entity_id": key[0], "rev": key[1]} for code in codes)
            content = payload.get("content") if isinstance(payload, dict) else None
            content = content if isinstance(content, dict) else {}
            payload_links = payload.get("links") if isinstance(payload, dict) else None
            payload_links = payload_links if isinstance(payload_links, list) else []
            is_conflict = content.get("category") == "conflict" or any(
                isinstance(link, dict) and link.get("rel_type") == "conflicts_with"
                for link in payload_links + link_map.get(key, [])
            )
            previous = conflicts.get(key[0])
            if not is_conflict and previous is None:
                continue
            status = content.get("resolution_status")
            if (status in ("resolved", "not_a_conflict") and key in valid_approvals
                    and not codes and key not in invalid_keys):
                conflicts.pop(key[0], None)
                continue
            title = extract_title(content, str(key[0]))
            related_links = {(link["target_id"], link["target_rev"]): link
                             for link in (previous["links"] if previous else [])}
            for link in link_map.get(key, []):
                if link["rel_type"] == "conflicts_with":
                    related_links[(link["target_id"], link["target_rev"])] = link
            conflicts[key[0]] = {"entity_id": key[0], "rev": key[1], "title": title,
                                 "resolution_status": status if isinstance(status, str) else None,
                                 "links": list(related_links.values())}
        return {"integrity": "pass" if not findings else "fail", "findings": findings,
                "term_impacts": impacts, "revisions_checked": len(revisions),
                "open_conflicts": list(conflicts.values()),
                "withdrawn": [
                    {"entity_id": eid, "rev": rev}
                    for eid, rev in sorted(withdrawn_keys, key=lambda item: (str(item[0]), item[1]))
                ]}


# --- Packages 19-25: task events, policies, impact, evidence-chain, obligations ---

def _extract_policy_obligations_by_category(content: dict | None) -> dict[str, list[dict]]:
    """Normalize obligations declared in a policy revision keyed by category ('*' = global)."""
    by_cat: dict[str, list[dict]] = {}
    if not isinstance(content, dict):
        return by_cat

    def add_item(cat: str, raw_item) -> None:
        if isinstance(raw_item, str):
            norm = {"criterion_ref": raw_item} if CRITERION_REF_RE.fullmatch(raw_item) else {"obligation_id": raw_item}
        elif isinstance(raw_item, dict):
            norm = dict(raw_item)
        else:
            return
        by_cat.setdefault(cat, []).append(norm)

    obligations = content.get("obligations")
    if isinstance(obligations, list):
        for item in obligations:
            if not isinstance(item, dict):
                continue
            item_cats = extract_task_categories(item)
            if not item_cats:
                item_cats = ["*"]
            for cat in item_cats:
                add_item(cat, item)

    cat_map = content.get("category_obligations")
    if isinstance(cat_map, dict):
        for raw_cat, items in cat_map.items():
            cat = _non_empty_str(raw_cat)
            if cat is None:
                continue
            if isinstance(items, list):
                for item in items:
                    add_item(cat, item)
            else:
                add_item(cat, items)

    for cat in extract_task_categories(content):
        by_cat.setdefault(cat, [])

    return by_cat


def _normalize_obligation_list(items: list[dict]) -> list[str]:
    return sorted(canonical(item) for item in items)


def _compute_affected_categories(base_content: dict | None, new_content: dict | None) -> list[str]:
    new_map = _extract_policy_obligations_by_category(new_content)
    if base_content is None:
        return sorted(new_map.keys())
    base_map = _extract_policy_obligations_by_category(base_content)
    all_cats = set(base_map.keys()) | set(new_map.keys())
    affected = []
    for cat in sorted(all_cats):
        if _normalize_obligation_list(base_map.get(cat, [])) != _normalize_obligation_list(new_map.get(cat, [])):
            affected.append(cat)
    return affected


def _check_pause_authority(conn, project_id: UUID, principal: Principal | None) -> None:
    if principal is None:
        raise HTTPException(403, "apply_pause requires an authenticated human_owner or active mandate")
    if principal.kind == "human_owner" and principal.channel in TRUSTED_OWNER_CHANNELS:
        return
    mandate = conn.execute(
        """SELECT 1 FROM mandates
           WHERE project_id = %s
             AND subject_id = %s
             AND operation = 'user_acceptance'
             AND target_kind IN ('task', 'policy')
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now())
           LIMIT 1""",
        (project_id, principal.subject_id),
    ).fetchone()
    if not mandate:
        raise HTTPException(
            403,
            "apply_pause requires a human_owner on a trusted channel or an active task/policy mandate",
        )


def _build_evidence_chain(conn, project_id: UUID, task_id: UUID, task_rev: int) -> dict:
    entity_rows = conn.execute(
        "SELECT id, kind, head_rev FROM entities WHERE project_id = %s",
        (project_id,),
    ).fetchall()
    entities_by_id = {row["id"]: row for row in entity_rows}

    rev_rows = conn.execute(
        "SELECT entity_id, rev, payload, digest FROM revisions WHERE project_id = %s",
        (project_id,),
    ).fetchall()
    revs_by_key = {(row["entity_id"], row["rev"]): row for row in rev_rows}

    link_rows = conn.execute(
        """SELECT from_id, from_rev, to_id, to_rev, rel_type
           FROM revision_links WHERE project_id = %s
           ORDER BY from_id, from_rev, to_id, to_rev, rel_type""",
        (project_id,),
    ).fetchall()

    approval_rows = conn.execute(
        """SELECT a.event_id, a.entity_id, a.rev, a.approval_kind, a.asserted_by,
                  a.subject_id, a.reason, a.channel, a.created_at
           FROM approvals a
           WHERE a.project_id = %s
             AND a.approval_kind <> 'revocation'
             AND NOT EXISTS (
                 SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
             )
           ORDER BY a.created_at ASC, a.event_id ASC""",
        (project_id,),
    ).fetchall()
    approvals_by_key: dict[tuple[UUID, int], list[dict]] = {}
    for row in approval_rows:
        approvals_by_key.setdefault((row["entity_id"], row["rev"]), []).append(dict(row))

    adj: dict[tuple[UUID, int], list[tuple[UUID, int, str, str]]] = {}
    for l in link_rows:
        fk = (l["from_id"], l["from_rev"])
        tk = (l["to_id"], l["to_rev"])
        adj.setdefault(fk, []).append((tk[0], tk[1], l["rel_type"], "outbound"))
        adj.setdefault(tk, []).append((fk[0], fk[1], l["rel_type"], "inbound"))

    allowed_kinds = {
        "evidence_obligation", "acceptance_criterion",
        "check_action", "check_result", "evidence", "evidence_ref",
    }
    visited: dict[tuple[UUID, int], dict] = {}
    edges: list[dict] = []
    seen_edges: set[tuple] = set()
    stale_links: list[dict] = []

    def make_node(eid: UUID, rev: int) -> dict | None:
        ent = entities_by_id.get(eid)
        r = revs_by_key.get((eid, rev))
        if not ent or not r:
            return None
        payload = json.loads(r["payload"])
        content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
        return {
            "entity_id": str(eid),
            "kind": ent["kind"],
            "rev": rev,
            "head_rev": ent["head_rev"],
            "stale": rev != ent["head_rev"],
            "normative_status": payload.get("normative_status"),
            "criterion_ref": content.get("criterion_ref"),
            "title": extract_title(content, str(eid)),
            "content": content,
            "active_approvals": approvals_by_key.get((eid, rev), []),
        }

    root_key = (task_id, task_rev)
    queue: list[tuple[UUID, int]] = [root_key]
    seen_traversal: set[tuple[UUID, int]] = {root_key}

    while queue:
        cur_id, cur_rev = queue.pop(0)
        for nbr_id, nbr_rev, rel_type, direction in adj.get((cur_id, cur_rev), []):
            nbr_ent = entities_by_id.get(nbr_id)
            if not nbr_ent or nbr_ent["kind"] not in allowed_kinds:
                continue
            edge_key = (
                (str(cur_id), cur_rev, str(nbr_id), nbr_rev, rel_type)
                if direction == "outbound"
                else (str(nbr_id), nbr_rev, str(cur_id), cur_rev, rel_type)
            )
            if edge_key not in seen_edges:
                seen_edges.add(edge_key)
                edge_is_stale = nbr_rev != nbr_ent["head_rev"]
                edge_obj = {
                    "from_id": edge_key[0],
                    "from_rev": edge_key[1],
                    "to_id": edge_key[2],
                    "to_rev": edge_key[3],
                    "rel_type": edge_key[4],
                    "stale": edge_is_stale,
                }
                edges.append(edge_obj)
                if edge_is_stale:
                    stale_links.append(edge_obj)
            nkey = (nbr_id, nbr_rev)
            if nkey not in visited:
                node = make_node(nbr_id, nbr_rev)
                if node is not None:
                    visited[nkey] = node
            if nkey not in seen_traversal:
                seen_traversal.add(nkey)
                queue.append(nkey)

    nodes_list = list(visited.values())
    grouped = {
        "obligations": [n for n in nodes_list if n["kind"] in ("evidence_obligation", "acceptance_criterion")],
        "check_actions": [n for n in nodes_list if n["kind"] == "check_action"],
        "check_results": [n for n in nodes_list if n["kind"] == "check_result"],
        "evidence": [n for n in nodes_list if n["kind"] in ("evidence", "evidence_ref")],
    }
    has_stale = any(n["stale"] for n in nodes_list) or bool(stale_links)
    return {
        "task_id": str(task_id),
        "task_rev": task_rev,
        "has_stale": has_stale,
        "stale_links": stale_links,
        "edges": edges,
        **grouped,
        "nodes": nodes_list,
    }


def _latest_approved_rev(conn, project_id: UUID, entity_id: UUID, before_rev: int | None = None) -> int | None:
    if before_rev is not None:
        row = conn.execute(
            """SELECT max(a.rev) AS approved_rev
               FROM approvals a
               WHERE a.project_id = %s
                 AND a.entity_id = %s
                 AND a.rev < %s
                 AND a.approval_kind IN ('normative_approval','conflict_resolution')
                 AND NOT EXISTS (
                     SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                 )""",
            (project_id, entity_id, before_rev),
        ).fetchone()
    else:
        row = conn.execute(
            """SELECT max(a.rev) AS approved_rev
               FROM approvals a
               WHERE a.project_id = %s
                 AND a.entity_id = %s
                 AND a.approval_kind IN ('normative_approval','conflict_resolution')
                 AND NOT EXISTS (
                     SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                 )""",
            (project_id, entity_id),
        ).fetchone()
    return row["approved_rev"] if row else None


@app.post("/projects/{project_id}/tasks/{task_id}/events", status_code=201)
def create_task_event(
    project_id: UUID,
    task_id: UUID,
    request: TaskEventRequest,
    http_request: FastAPIRequest,
):
    token = extract_token(http_request)
    if (request.policy_entity_id is None) != (request.policy_rev is None):
        raise HTTPException(
            422,
            "policy_entity_id and policy_rev must be provided together",
        )
    clean_reason = _non_empty_str(request.reason)
    with transaction(project_id) as conn:
        principal = resolve_principal(conn, token)
        task_entity = read_entity(conn, project_id, task_id, lock=True)
        if task_entity["kind"] != "task":
            raise HTTPException(400, "Target entity must have kind='task'")
        read_revision(conn, project_id, task_id, request.task_rev)
        if request.policy_entity_id is not None:
            read_revision(conn, project_id, request.policy_entity_id, request.policy_rev)
        try:
            row = conn.execute(
                """INSERT INTO task_events (
                       project_id, task_entity_id, task_rev, attempt_no, state,
                       subject_id, policy_entity_id, policy_rev, reason, evidence_refs
                   )
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb)
                   RETURNING event_id, project_id, task_entity_id, task_rev, attempt_no,
                             state, subject_id, policy_entity_id, policy_rev, reason,
                             evidence_refs, created_at""",
                (
                    project_id,
                    task_id,
                    request.task_rev,
                    request.attempt_no,
                    request.state,
                    principal.subject_id if principal else None,
                    request.policy_entity_id,
                    request.policy_rev,
                    clean_reason,
                    canonical(request.evidence_refs),
                ),
            ).fetchone()
        except errors.RaiseException as exc:
            msg = str(exc.diag.message_primary or exc)
            if "kind=task" in msg:
                raise HTTPException(400, msg) from exc
            raise HTTPException(409, msg) from exc
        return row


@app.get("/projects/{project_id}/tasks/{task_id}/events")
def list_task_events(project_id: UUID, task_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        task_entity = read_entity(conn, project_id, task_id)
        if task_entity["kind"] != "task":
            raise HTTPException(400, "Target entity must have kind='task'")
        events = conn.execute(
            """SELECT event_id, project_id, task_entity_id, task_rev, attempt_no,
                      state, subject_id, policy_entity_id, policy_rev, reason,
                      evidence_refs, created_at
               FROM task_events
               WHERE project_id = %s AND task_entity_id = %s
               ORDER BY created_at ASC, event_id ASC""",
            (project_id, task_id),
        ).fetchall()
        attempts_map: dict[int, dict] = {}
        for ev in events:
            ano = ev["attempt_no"]
            entry = attempts_map.get(ano)
            if entry is None:
                entry = {
                    "attempt_no": ano,
                    "current_state": ev["state"],
                    "task_rev": ev["task_rev"],
                    "event_count": 0,
                    "last_event_at": ev["created_at"],
                }
                attempts_map[ano] = entry
            entry["current_state"] = ev["state"]
            entry["task_rev"] = ev["task_rev"]
            entry["event_count"] += 1
            entry["last_event_at"] = ev["created_at"]
        last_ev = events[-1] if events else None
        return {
            "task_id": str(task_id),
            "head_rev": task_entity["head_rev"],
            "current_state": last_ev["state"] if last_ev else None,
            "current_attempt_no": last_ev["attempt_no"] if last_ev else None,
            "attempts": [attempts_map[k] for k in sorted(attempts_map.keys())],
            "events": events,
        }


@app.get("/projects/{project_id}/policies/active")
def list_active_policies(project_id: UUID, include_drafts: bool = False):
    with transaction(project_id, readonly=True) as conn:
        rows = conn.execute(
            """SELECT e.id, e.head_rev,
                (SELECT max(a.rev) FROM approvals a
                 WHERE a.project_id = e.project_id
                   AND a.entity_id = e.id
                   AND a.approval_kind IN ('normative_approval','conflict_resolution')
                   AND NOT EXISTS (
                       SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                   )) AS approved_rev
               FROM entities e
               WHERE e.project_id = %s AND e.kind = 'policy'
               ORDER BY e.id""",
            (project_id,),
        ).fetchall()
        result = []
        for row in rows:
            if not include_drafts and row["approved_rev"] is None:
                continue
            active_rev = row["approved_rev"] if row["approved_rev"] is not None else row["head_rev"]
            rev_row = read_revision(conn, project_id, row["id"], active_rev)
            payload = json.loads(rev_row["payload"])
            result.append({
                "id": row["id"],
                "head_rev": row["head_rev"],
                "approved_rev": row["approved_rev"],
                "active_rev": active_rev,
                "normative_status": payload.get("normative_status"),
                "content": payload.get("content"),
            })
        return result


@app.post("/projects/{project_id}/policies/{policy_id}/impact")
def policy_impact(
    project_id: UUID,
    policy_id: UUID,
    request: PolicyImpactRequest,
    http_request: FastAPIRequest,
):
    token = extract_token(http_request)
    with transaction(project_id) as conn:
        principal = resolve_principal(conn, token)
        if request.apply_pause:
            _check_pause_authority(conn, project_id, principal)
        policy_entity = read_entity(conn, project_id, policy_id)
        if policy_entity["kind"] != "policy":
            raise HTTPException(400, "Target entity must have kind='policy'")
        new_rev_row = read_revision(conn, project_id, policy_id, request.new_rev)
        new_payload = json.loads(new_rev_row["payload"])
        new_content = new_payload.get("content") if isinstance(new_payload.get("content"), dict) else {}

        base_rev = _latest_approved_rev(conn, project_id, policy_id, before_rev=request.new_rev)
        if base_rev is None and request.new_rev > 1:
            base_rev = request.new_rev - 1
        base_content = None
        if base_rev is not None:
            base_row = read_revision(conn, project_id, policy_id, base_rev)
            base_payload = json.loads(base_row["payload"])
            base_content = base_payload.get("content") if isinstance(base_payload.get("content"), dict) else {}

        affected_categories = _compute_affected_categories(base_content, new_content)
        affected_cat_set = set(affected_categories)

        task_rows = conn.execute(
            """SELECT e.id, e.head_rev, r.payload
               FROM entities e
               JOIN revisions r ON (r.project_id, r.entity_id, r.rev) = (e.project_id, e.id, e.head_rev)
               WHERE e.project_id = %s AND e.kind = 'task'
               ORDER BY e.id""",
            (project_id,),
        ).fetchall()

        affected_tasks = []
        unaffected_tasks = []
        paused_task_ids = []
        clean_reason = _non_empty_str(request.reason) or f"Paused due to policy change ({policy_id}@{request.new_rev})"

        for trow in task_rows:
            tpayload = json.loads(trow["payload"])
            tcontent = tpayload.get("content") if isinstance(tpayload.get("content"), dict) else {}
            tcats = extract_task_categories(tcontent)
            is_affected = ("*" in affected_cat_set) or any(cat in affected_cat_set for cat in tcats)
            summary = {
                "entity_id": str(trow["id"]),
                "task_rev": trow["head_rev"],
                "categories": tcats,
                "title": extract_title(tcontent, str(trow["id"])),
            }
            if is_affected:
                affected_tasks.append(summary)
                if request.apply_pause:
                    last_ev = conn.execute(
                        """SELECT attempt_no, state FROM task_events
                           WHERE project_id = %s AND task_entity_id = %s
                           ORDER BY created_at DESC, event_id DESC
                           LIMIT 1""",
                        (project_id, trow["id"]),
                    ).fetchone()
                    if last_ev and last_ev["state"] in ("cancelled", "rejected"):
                        continue
                    attempt_no = last_ev["attempt_no"] if last_ev else 1
                    conn.execute(
                        """INSERT INTO task_events (
                               project_id, task_entity_id, task_rev, attempt_no, state,
                               subject_id, policy_entity_id, policy_rev, reason, evidence_refs
                           )
                           VALUES (%s,%s,%s,%s,'paused_policy_change',%s,%s,%s,%s,'[]'::jsonb)""",
                        (
                            project_id,
                            trow["id"],
                            trow["head_rev"],
                            attempt_no,
                            principal.subject_id if principal else None,
                            policy_id,
                            request.new_rev,
                            clean_reason,
                        ),
                    )
                    paused_task_ids.append(str(trow["id"]))
            else:
                unaffected_tasks.append(summary)

        return {
            "policy_id": str(policy_id),
            "new_rev": request.new_rev,
            "base_rev": base_rev,
            "affected_categories": affected_categories,
            "affected_tasks": affected_tasks,
            "unaffected_tasks": unaffected_tasks,
            "applied_pause": request.apply_pause,
            "paused_task_ids": paused_task_ids,
        }


@app.get("/projects/{project_id}/tasks/{task_id}/evidence-chain")
def get_task_evidence_chain(project_id: UUID, task_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        task_entity = read_entity(conn, project_id, task_id)
        if task_entity["kind"] != "task":
            raise HTTPException(400, "Target entity must have kind='task'")
        return _build_evidence_chain(conn, project_id, task_id, task_entity["head_rev"])


@app.get("/projects/{project_id}/tasks/{task_id}/obligations")
def get_task_obligations(
    project_id: UUID,
    task_id: UUID,
    policy_id: UUID | None = None,
    policy_rev: int | None = None,
):
    if policy_rev is not None and policy_id is None:
        raise HTTPException(422, "policy_rev requires policy_id")
    if policy_rev is not None and policy_rev <= 0:
        raise HTTPException(422, "policy_rev must be > 0")

    with transaction(project_id, readonly=True) as conn:
        task_entity = read_entity(conn, project_id, task_id)
        if task_entity["kind"] != "task":
            raise HTTPException(400, "Target entity must have kind='task'")
        task_rev_row = read_revision(conn, project_id, task_id, task_entity["head_rev"])
        task_payload = json.loads(task_rev_row["payload"])
        task_content = task_payload.get("content") if isinstance(task_payload.get("content"), dict) else {}
        task_categories = extract_task_categories(task_content)

        last_ev = conn.execute(
            """SELECT state, attempt_no FROM task_events
               WHERE project_id = %s AND task_entity_id = %s
               ORDER BY created_at DESC, event_id DESC
               LIMIT 1""",
            (project_id, task_id),
        ).fetchone()
        task_state = last_ev["state"] if last_ev else None

        chosen_policy_id: UUID | None = None
        chosen_policy_rev: int | None = None
        chosen_approved_rev: int | None = None

        if policy_id is not None:
            pol_ent = read_entity(conn, project_id, policy_id)
            if pol_ent["kind"] != "policy":
                raise HTTPException(400, "policy_id must reference an entity with kind='policy'")
            chosen_policy_id = policy_id
            chosen_approved_rev = _latest_approved_rev(conn, project_id, policy_id)
            if policy_rev is not None:
                read_revision(conn, project_id, policy_id, policy_rev)
                chosen_policy_rev = policy_rev
            else:
                chosen_policy_rev = chosen_approved_rev if chosen_approved_rev is not None else pol_ent["head_rev"]
        else:
            pol_rows = conn.execute(
                """SELECT e.id, e.head_rev,
                    (SELECT max(a.rev) FROM approvals a
                     WHERE a.project_id = e.project_id
                       AND a.entity_id = e.id
                       AND a.approval_kind IN ('normative_approval','conflict_resolution')
                       AND NOT EXISTS (
                           SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                       )) AS approved_rev
                   FROM entities e
                   WHERE e.project_id = %s AND e.kind = 'policy'
                   ORDER BY e.id""",
                (project_id,),
            ).fetchall()
            active_pols = [r for r in pol_rows if r["approved_rev"] is not None]
            if active_pols:
                chosen = active_pols[-1]
                chosen_policy_id = chosen["id"]
                chosen_approved_rev = chosen["approved_rev"]
                chosen_policy_rev = chosen["approved_rev"]

        if chosen_policy_id is None or chosen_policy_rev is None:
            return {
                "task_id": str(task_id),
                "task_rev": task_entity["head_rev"],
                "categories": task_categories,
                "policy": None,
                "task_state": task_state,
                "obligations": [],
            }

        pol_rev_row = read_revision(conn, project_id, chosen_policy_id, chosen_policy_rev)
        pol_payload = json.loads(pol_rev_row["payload"])
        pol_content = pol_payload.get("content") if isinstance(pol_payload.get("content"), dict) else {}
        ob_by_cat = _extract_policy_obligations_by_category(pol_content)

        applicable: list[tuple[str, dict]] = []
        seen_ob_keys: set[str] = set()
        for cat in ["*"] + task_categories:
            for item in ob_by_cat.get(cat, []):
                key = canonical({"category": cat, **item})
                if key not in seen_ob_keys:
                    seen_ob_keys.add(key)
                    applicable.append((cat, item))

        chain = _build_evidence_chain(conn, project_id, task_id, task_entity["head_rev"])
        chain_nodes = chain["nodes"]

        results = []
        for cat, item in applicable:
            ob_id = _non_empty_str(item.get("obligation_id")) or _non_empty_str(item.get("id"))
            ev_ob_id = _non_empty_str(item.get("evidence_obligation_id"))
            crit_ref = _non_empty_str(item.get("criterion_ref"))

            matched = []
            for node in chain_nodes:
                nc = node["content"]
                n_crit = _non_empty_str(node.get("criterion_ref"))
                n_ob = _non_empty_str(nc.get("obligation_id")) or _non_empty_str(nc.get("id"))
                if crit_ref and n_crit == crit_ref:
                    matched.append(node)
                elif ev_ob_id and node["entity_id"] == ev_ob_id:
                    matched.append(node)
                elif ob_id and (n_ob == ob_id or node["entity_id"] == ob_id):
                    matched.append(node)
                elif not (crit_ref or ob_id or ev_ob_id) and node["kind"] in ("check_result", "evidence"):
                    matched.append(node)

            has_fresh_evidence = any(
                (not n["stale"]) and (
                    n["kind"] in ("check_result", "evidence")
                    or any(a["approval_kind"] == "technical_verification" for a in n["active_approvals"])
                )
                for n in matched
            )
            has_stale = any(n["stale"] for n in matched)

            if task_state == "paused_policy_change":
                status = "paused_policy_change"
            elif has_fresh_evidence:
                status = "satisfied"
            elif has_stale:
                status = "stale"
            else:
                status = "missing"

            results.append({
                "obligation_id": ob_id or ev_ob_id,
                "criterion_ref": crit_ref,
                "category": cat,
                "status": status,
                "matched_entities": [
                    {
                        "entity_id": n["entity_id"],
                        "kind": n["kind"],
                        "rev": n["rev"],
                        "stale": n["stale"],
                    }
                    for n in matched
                ],
                "basis": {
                    "policy_id": str(chosen_policy_id),
                    "policy_rev": chosen_policy_rev,
                },
            })

        return {
            "task_id": str(task_id),
            "task_rev": task_entity["head_rev"],
            "categories": task_categories,
            "policy": {
                "entity_id": str(chosen_policy_id),
                "rev": chosen_policy_rev,
                "approved_rev": chosen_approved_rev,
            },
            "task_state": task_state,
            "obligations": results,
        }


# --- Packages 46, 47, 48, 49: scoped glossary, reverse trace, entity impact ---

@app.get("/projects/{project_id}/glossary")
def get_glossary(
    project_id: UUID,
    scope: str | None = None,
    include_global: bool = True,
):
    clean_scope = scope.strip() if isinstance(scope, str) and scope.strip() else None
    allowed_scopes: set[str] | None = None
    if clean_scope is not None:
        allowed_scopes = {clean_scope}
        if include_global:
            allowed_scopes.add("global")
    with transaction(project_id, readonly=True) as conn:
        rows = conn.execute(
            """SELECT e.id, e.head_rev, r.payload, r.digest,
                (SELECT max(a.rev) FROM approvals a
                 WHERE a.project_id = e.project_id
                   AND a.entity_id = e.id
                   AND a.approval_kind IN ('normative_approval','conflict_resolution')
                   AND NOT EXISTS (
                       SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                   )) AS approved_rev
               FROM entities e
               JOIN revisions r
                 ON (r.project_id, r.entity_id, r.rev) = (e.project_id, e.id, e.head_rev)
               WHERE e.project_id = %s AND e.kind = 'term'
               ORDER BY e.id""",
            (project_id,),
        ).fetchall()
        result = []
        for row in rows:
            payload = json.loads(row["payload"])
            content = payload.get("content") if isinstance(payload.get("content"), dict) else {}
            term_scope = _non_empty_str(content.get("scope")) or "project"
            if allowed_scopes is not None and term_scope not in allowed_scopes:
                continue
            normative_force = _compute_normative_force(
                conn, project_id, row["id"], row["head_rev"], row["approved_rev"]
            )
            result.append({
                "entity_id": str(row["id"]),
                "head_rev": row["head_rev"],
                "approved_rev": row["approved_rev"],
                "normative_force": normative_force,
                "latest": {
                    "rev": row["head_rev"],
                    "digest": row["digest"],
                    "term": content.get("term"),
                    "definition": content.get("definition"),
                    "scope": term_scope,
                    "content": content,
                },
            })
        return result


@app.get("/projects/{project_id}/entities/{entity_id}/revisions/{rev}/reverse-trace")
def reverse_trace(
    project_id: UUID,
    entity_id: UUID,
    rev: int,
    max_depth: int = 3,
):
    if rev <= 0:
        raise HTTPException(422, "rev must be > 0")
    if not (1 <= max_depth <= 5):
        raise HTTPException(422, "max_depth must be between 1 and 5")
    with transaction(project_id, readonly=True) as conn:
        target_entity = read_entity(conn, project_id, entity_id)
        read_revision(conn, project_id, entity_id, rev)
        entity_rows = conn.execute(
            "SELECT id, kind, head_rev FROM entities WHERE project_id = %s",
            (project_id,),
        ).fetchall()
        entities_by_id = {row["id"]: row for row in entity_rows}
        link_rows = conn.execute(
            """SELECT from_id, from_rev, to_id, to_rev, rel_type, rationale
               FROM revision_links
               WHERE project_id = %s
               ORDER BY from_id, from_rev, to_id, to_rev, rel_type""",
            (project_id,),
        ).fetchall()
        inbound: dict[tuple[UUID, int], list[dict]] = {}
        for row in link_rows:
            inbound.setdefault((row["to_id"], row["to_rev"]), []).append(row)

        dependents = []
        queue: list[tuple[UUID, int, int]] = [(entity_id, rev, 0)]
        seen_nodes: set[tuple[UUID, int]] = {(entity_id, rev)}
        while queue:
            cur_id, cur_rev, cur_depth = queue.pop(0)
            if cur_depth >= max_depth:
                continue
            target_info = entities_by_id.get(cur_id)
            target_head = target_info["head_rev"] if target_info else cur_rev
            for edge in inbound.get((cur_id, cur_rev), []):
                from_id = edge["from_id"]
                from_rev = edge["from_rev"]
                from_info = entities_by_id.get(from_id)
                if from_info is None:
                    continue
                dependents.append({
                    "entity_id": str(from_id),
                    "rev": from_rev,
                    "kind": from_info["kind"],
                    "rel_type": edge["rel_type"],
                    "rationale": edge["rationale"],
                    "depth": cur_depth + 1,
                    "pinned_target_rev": cur_rev,
                    "is_stale": cur_rev < target_head,
                })
                node_key = (from_id, from_rev)
                if node_key not in seen_nodes:
                    seen_nodes.add(node_key)
                    queue.append((from_id, from_rev, cur_depth + 1))

        return {
            "target": {
                "entity_id": str(entity_id),
                "rev": rev,
                "kind": target_entity["kind"],
            },
            "head_rev": target_entity["head_rev"],
            "is_target_stale": rev < target_entity["head_rev"],
            "max_depth": max_depth,
            "dependents": dependents,
        }


@app.get("/projects/{project_id}/entities/{entity_id}/impact")
def entity_impact(project_id: UUID, entity_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        entity = read_entity(conn, project_id, entity_id)
        head_rev = entity["head_rev"]
        if entity["kind"] == "intent":
            impact_kind = "intent_impact"
        elif entity["kind"] == "requirement":
            impact_kind = "requirement_impact"
        else:
            impact_kind = "entity_impact"

        rows = conn.execute(
            """SELECT l.from_id, l.from_rev, e.kind, l.to_rev, l.rel_type, l.rationale
               FROM revision_links l
               JOIN entities e ON (e.project_id, e.id) = (l.project_id, l.from_id)
               WHERE l.project_id = %s
                 AND l.to_id = %s
                 AND l.from_rev = e.head_rev
               ORDER BY l.from_id, l.to_rev, l.rel_type""",
            (project_id, entity_id),
        ).fetchall()
        stale_dependents = []
        current_dependents = []
        for row in rows:
            entry = {
                "entity_id": str(row["from_id"]),
                "rev": row["from_rev"],
                "kind": row["kind"],
                "rel_type": row["rel_type"],
                "rationale": row["rationale"],
                "pinned_target_rev": row["to_rev"],
            }
            if row["to_rev"] < head_rev:
                stale_dependents.append(entry)
            elif row["to_rev"] == head_rev:
                current_dependents.append(entry)

        return {
            "impact_kind": impact_kind,
            "entity_id": str(entity_id),
            "kind": entity["kind"],
            "head_rev": head_rev,
            "stale_dependents": stale_dependents,
            "current_dependents": current_dependents,
        }


# --- Minimal secured owner web UI (stdlib only) ---

def _owner_html_headers() -> dict[str, str]:
    return {
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    }


_UI_VIEW_BY_KIND = {
    "intent": "goals",
    "task": "goals",
    "decision": "decisions",
    "policy": "policies",
    "requirement": "requirements",
    "acceptance_criterion": "criteria",
    "evidence_obligation": "criteria",
    "idea": "ideas",
    "term": "glossary",
    "source": "sources",
    "evidence_ref": "sources",
    "evidence": "sources",
    "check_action": "sources",
    "check_result": "sources",
}


def _ui_entity_href(project_id: UUID, entity_id: UUID, kind: str) -> str:
    view = _UI_VIEW_BY_KIND.get(kind, "registry")
    return f"/ui/#/{quote(str(project_id), safe='')}/{quote(str(entity_id), safe='')}?view={quote(view, safe='')}"


def _owner_page(title: str, body: str, status_code: int = 200) -> HTMLResponse:
    esc_title = html.escape(title, quote=True)
    doc = (
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>"
        f"<title>{esc_title}</title>"
        "<style>"
        "body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.4;}"
        "table{border-collapse:collapse;width:100%;margin-top:1rem;}"
        "th,td{border:1px solid #ccc;padding:.5rem;text-align:left;vertical-align:top;}"
        ".error{color:#a00;font-weight:600;}"
        ".selected-row{background:#eef6ff;outline:2px solid #2563eb;outline-offset:-2px;}"
        ".selected-badge{display:inline-block;margin-top:.35rem;padding:.15rem .45rem;font-size:.75rem;font-weight:600;color:#1d4ed8;background:#dbeafe;border:1px solid #93c5fd;border-radius:4px;}"
        ".ui-link{display:inline-block;margin-top:.35rem;font-size:.85rem;color:#1d4ed8;text-decoration:none;}"
        ".ui-link:hover{text-decoration:underline;}"
        "code{font-size:.9em;word-break:break-all;}"
        "</style></head><body>"
        f"{body}</body></html>"
    )
    return HTMLResponse(content=doc, status_code=status_code, headers=_owner_html_headers())


def _active_owner_count(conn) -> int:
    row = conn.execute(
        """SELECT count(*) AS cnt FROM subjects
           WHERE kind = 'human_owner'
             AND active = true
             AND revoked_at IS NULL"""
    ).fetchone()
    return int(row["cnt"]) if row else 0


def _create_owner_web_session(conn, subject_id: UUID) -> str:
    raw_token = secrets.token_urlsafe(32)
    conn.execute(
        """INSERT INTO subject_credentials (
               id, subject_id, token_hash, channel, auth_assurance, expires_at
           ) VALUES (%s, %s, %s, 'owner_web_ui', 'password_session', now() + interval '30 days')""",
        (uuid4(), subject_id, sha256(raw_token)),
    )
    return raw_token


def _set_owner_session_cookie(response: RedirectResponse, token: str) -> RedirectResponse:
    response.set_cookie(
        key=OWNER_SESSION_COOKIE,
        value=token,
        httponly=True,
        samesite="strict",
        secure=cookie_secure(),
        path="/",
    )
    return response


def _render_setup(error_msg: str | None = None, status_code: int = 200) -> HTMLResponse:
    err_html = f"<p class='error'>{html.escape(error_msg, quote=True)}</p>" if error_msg else ""
    body = (
        "<h1>EFER — Первичная настройка владельца</h1>"
        "<p>Активный владелец ещё не создан. Задайте учётную запись для входа в консоль владельца.</p>"
        f"{err_html}"
        "<form method='post' action='/owner/setup'>"
        "<p><label for='username'>Логин (3–100 символов):</label><br>"
        "<input id='username' name='username' type='text' required minlength='3' maxlength='100' "
        "autocomplete='username' style='width:24rem;'></p>"
        "<p><label for='display_name'>Имя (отображаемое):</label><br>"
        "<input id='display_name' name='display_name' type='text' required maxlength='200' "
        "autocomplete='name' style='width:24rem;'></p>"
        "<p><label for='password'>Пароль (минимум 8 символов):</label><br>"
        "<input id='password' name='password' type='password' required minlength='8' "
        "autocomplete='new-password' style='width:24rem;'></p>"
        "<p><label for='password_confirm'>Повтор пароля:</label><br>"
        "<input id='password_confirm' name='password_confirm' type='password' required minlength='8' "
        "autocomplete='new-password' style='width:24rem;'></p>"
        "<button type='submit'>Создать владельца и войти</button>"
        "</form>"
    )
    return _owner_page("EFER — Первичная настройка", body, status_code=status_code)


def _safe_owner_next(value: str | None) -> str:
    if not value:
        return "/owner"
    v = value.strip()
    if (v == "/owner" or v.startswith("/owner?")) and not v.startswith("//") and "\\" not in v and "\r" not in v and "\n" not in v:
        return v
    return "/owner"


def _render_login(error_msg: str | None = None, status_code: int = 200, next_url: str = "/owner") -> HTMLResponse:
    err_html = f"<p class='error'>{html.escape(error_msg, quote=True)}</p>" if error_msg else ""
    safe_next = html.escape(_safe_owner_next(next_url), quote=True)
    body = (
        "<h1>EFER — Вход владельца</h1>"
        f"{err_html}"
        "<form method='post' action='/owner/login'>"
        f"<input type='hidden' name='next' value='{safe_next}'>"
        "<p><label for='username'>Логин:</label><br>"
        "<input id='username' name='username' type='text' required autocomplete='username' style='width:24rem;'></p>"
        "<p><label for='password'>Пароль:</label><br>"
        "<input id='password' name='password' type='password' required autocomplete='current-password' style='width:24rem;'></p>"
        "<button type='submit'>Войти</button>"
        "</form>"
        "<details style='margin-top:1.5rem;'>"
        "<summary style='cursor:pointer;'>Войти по токену</summary>"
        "<form method='post' action='/owner/login' style='margin-top:.75rem;'>"
        f"<input type='hidden' name='next' value='{safe_next}'>"
        "<p><label for='token'>Owner Web UI token:</label><br>"
        "<input id='token' name='token' type='password' required autocomplete='off' style='width:24rem;'></p>"
        "<button type='submit'>Войти по токену</button>"
        "</form>"
        "</details>"
    )
    return _owner_page("EFER — Вход владельца", body, status_code=status_code)


async def _parse_form(request: FastAPIRequest) -> dict[str, str]:
    raw = await request.body()
    parsed = parse_qs(raw.decode("utf-8", errors="replace"), keep_blank_values=True)
    return {key: values[0] for key, values in parsed.items() if values}


def _resolve_owner_web_session(conn, request: FastAPIRequest) -> tuple[str, Principal] | None:
    session_token = request.cookies.get(OWNER_SESSION_COOKIE)
    if not session_token:
        return None
    principal = resolve_principal(conn, session_token)
    if principal is None or principal.kind != "human_owner" or principal.channel != "owner_web_ui":
        return None
    return session_token, principal


@app.get("/owner/setup", response_class=HTMLResponse)
def owner_setup_form():
    with transaction(readonly=True) as conn:
        if _active_owner_count(conn) > 0:
            return RedirectResponse(url="/owner/login", status_code=303, headers=_owner_html_headers())
    return _render_setup()


@app.post("/owner/setup")
async def owner_setup_submit(request: FastAPIRequest):
    form = await _parse_form(request)
    username = form.get("username", "").strip()
    display_name = form.get("display_name", "").strip()
    password = form.get("password", "")
    password_confirm = form.get("password_confirm", "")

    try:
        with transaction() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(%s)", (OWNER_SETUP_LOCK_ID,))
            if _active_owner_count(conn) > 0:
                return _owner_page(
                    "EFER — Настройка недоступна",
                    "<h1>Доступ запрещён</h1><p class='error'>Владелец уже создан. Повторная первичная настройка недоступна.</p>"
                    "<p><a href='/owner/login'>Перейти ко входу</a></p>",
                    status_code=403,
                )
            if not (3 <= len(username) <= 100):
                return _render_setup("Логин должен содержать от 3 до 100 символов.", status_code=400)
            if not (1 <= len(display_name) <= 200):
                return _render_setup("Имя должно содержать от 1 до 200 символов.", status_code=400)
            if len(password) < 8:
                return _render_setup("Пароль должен содержать минимум 8 символов.", status_code=400)
            if not hmac.compare_digest(password, password_confirm):
                return _render_setup("Пароли не совпадают.", status_code=400)

            subject_id = uuid4()
            password_hash = hash_password(password)
            conn.execute(
                """INSERT INTO subjects (id, kind, display_name, username, password_hash)
                   VALUES (%s, 'human_owner', %s, %s, %s)""",
                (subject_id, display_name, username, password_hash),
            )
            session_token = _create_owner_web_session(conn, subject_id)
    except errors.UniqueViolation:
        return _render_setup("Такой логин уже используется.", status_code=409)

    response = RedirectResponse(url="/owner", status_code=303, headers=_owner_html_headers())
    return _set_owner_session_cookie(response, session_token)


@app.get("/owner/login", response_class=HTMLResponse)
def owner_login_form(next: str | None = None):
    with transaction(readonly=True) as conn:
        if _active_owner_count(conn) == 0:
            return RedirectResponse(url="/owner/setup", status_code=303, headers=_owner_html_headers())
    return _render_login(next_url=_safe_owner_next(next))


@app.post("/owner/login")
async def owner_login_submit(request: FastAPIRequest):
    form = await _parse_form(request)
    token = form.get("token", "").strip()
    username = form.get("username", "").strip()
    password = form.get("password", "")
    next_url = _safe_owner_next(form.get("next"))

    if token and not username:
        with transaction(readonly=True) as conn:
            principal = resolve_principal(conn, token)
        if principal is None or principal.kind != "human_owner" or principal.channel != "owner_web_ui":
            return _render_login("Неверный или неавторизованный owner_web_ui токен.", status_code=403, next_url=next_url)
        response = RedirectResponse(url=next_url, status_code=303, headers=_owner_html_headers())
        return _set_owner_session_cookie(response, token)

    if not username or not password:
        return _render_login("Укажите логин и пароль.", status_code=403, next_url=next_url)

    with transaction() as conn:
        row = conn.execute(
            """SELECT id, password_hash
               FROM subjects
               WHERE kind = 'human_owner'
                 AND username = %s
                 AND active = true
                 AND revoked_at IS NULL""",
            (username,),
        ).fetchone()
        if not row or not verify_password(password, row["password_hash"]):
            return _render_login("Неверный логин или пароль.", status_code=403, next_url=next_url)
        session_token = _create_owner_web_session(conn, row["id"])

    response = RedirectResponse(url=next_url, status_code=303, headers=_owner_html_headers())
    return _set_owner_session_cookie(response, session_token)


@app.post("/owner/logout")
def owner_logout():
    response = RedirectResponse(url="/owner/login", status_code=303, headers=_owner_html_headers())
    response.delete_cookie(key=OWNER_SESSION_COOKIE, path="/")
    return response


@app.get("/owner", response_class=HTMLResponse)
def owner_dashboard(request: FastAPIRequest, project_id: UUID | None = None, entity_id: UUID | None = None):
    with transaction(readonly=True) as conn:
        session = _resolve_owner_web_session(conn, request)
        if session is None:
            q_parts: list[str] = []
            if project_id is not None:
                q_parts.append(f"project_id={quote(str(project_id), safe='')}")
            if entity_id is not None:
                q_parts.append(f"entity_id={quote(str(entity_id), safe='')}")
            next_target = "/owner" + (f"?{'&'.join(q_parts)}" if q_parts else "")
            login_url = f"/owner/login?next={quote(next_target, safe='')}" if q_parts else "/owner/login"
            return RedirectResponse(url=login_url, status_code=303, headers=_owner_html_headers())
        session_token, principal = session
        projects = conn.execute("SELECT id, name FROM projects ORDER BY id").fetchall()
        csrf = csrf_token_for(session_token)

        parts = [
            f"<h1>EFER Owner Console</h1>",
            f"<p>Signed in as <strong>{html.escape(principal.display_name, quote=True)}</strong> "
            f"(channel: <code>{html.escape(principal.channel, quote=True)}</code>)</p>",
            "<form method='post' action='/owner/logout'><button type='submit'>Sign out</button></form>",
            "<h2>Projects</h2><ul>",
        ]
        for proj in projects:
            pid = str(proj["id"])
            pname = html.escape(proj["name"], quote=True)
            parts.append(f"<li><a href='/owner?project_id={html.escape(pid, quote=True)}'>{pname}</a> (<code>{html.escape(pid, quote=True)}</code>)</li>")
        parts.append("</ul>")

        if project_id is not None:
            conn.execute("SELECT set_config('efer.project_id', %s, true)", (str(project_id),))
            proj_row = conn.execute("SELECT id, name FROM projects WHERE id = %s", (project_id,)).fetchone()
            if not proj_row:
                parts.append("<p class='error'>Project not found.</p>")
            else:
                parts.append(f"<h2>Draft revisions in {html.escape(proj_row['name'], quote=True)}</h2>")
                rows = conn.execute(
                    """SELECT e.id, e.kind, e.head_rev, r.digest, r.payload
                       FROM entities e
                       JOIN revisions r
                         ON (r.project_id, r.entity_id, r.rev) = (e.project_id, e.id, e.head_rev)
                       WHERE e.project_id = %s
                         AND NOT EXISTS (
                             SELECT 1 FROM approvals a
                             WHERE a.project_id = e.project_id
                               AND a.entity_id = e.id
                               AND a.rev = e.head_rev
                               AND a.approval_kind IN ('normative_approval','conflict_resolution')
                               AND NOT EXISTS (
                                   SELECT 1 FROM approvals rv WHERE rv.revokes_event_id = a.event_id
                               )
                         )
                       ORDER BY e.kind, e.id""",
                    (project_id,),
                ).fetchall()
                if not rows:
                    parts.append("<p>No unapproved head revisions.</p>")
                else:
                    if entity_id is not None:
                        rows = sorted(rows, key=lambda r: (r["id"] != entity_id,))
                    parts.append(
                        "<table><thead><tr>"
                        "<th>Entity</th><th>Kind</th><th>Rev</th><th>Summary</th><th>Digest</th><th>Approve</th>"
                        "</tr></thead><tbody>"
                    )
                    approval_options = (
                        "normative_approval",
                        "conflict_resolution",
                        "risk_acceptance",
                        "deferral",
                        "technical_verification",
                        "semantic_check",
                        "user_acceptance",
                    )
                    options_html = "".join(
                        f"<option value='{html.escape(opt, quote=True)}'>{html.escape(opt, quote=True)}</option>"
                        for opt in approval_options
                    )
                    for row in rows:
                        payload = json.loads(row["payload"])
                        summary = extract_title(payload.get("content"), str(row["id"]))
                        is_selected = entity_id is not None and row["id"] == entity_id
                        row_attrs = " class='selected-row'" if is_selected else ""
                        selected_badge = (
                            "<br><span class='selected-badge'>Выбранная сущность</span>"
                            if is_selected
                            else ""
                        )
                        ui_href_esc = html.escape(
                            _ui_entity_href(project_id, row["id"], row["kind"]),
                            quote=True,
                        )
                        eid_esc = html.escape(str(row["id"]), quote=True)
                        kind_esc = html.escape(row["kind"], quote=True)
                        rev_esc = html.escape(str(row["head_rev"]), quote=True)
                        sum_esc = html.escape(summary, quote=True)
                        dig_esc = html.escape(row["digest"], quote=True)
                        pid_esc = html.escape(str(project_id), quote=True)
                        csrf_esc = html.escape(csrf, quote=True)
                        parts.append(
                            f"<tr{row_attrs}><td><code>{eid_esc}</code>{selected_badge}"
                            f"<br><a class='ui-link' href='{ui_href_esc}' target='_blank' rel='noopener noreferrer'>Открыть карточку в /ui/</a></td>"
                            f"<td>{kind_esc}</td>"
                            f"<td>{rev_esc}</td>"
                            f"<td>{sum_esc}</td>"
                            f"<td><code>{dig_esc}</code></td>"
                            f"<td><form method='post' action='/owner/approve'>"
                            f"<input type='hidden' name='csrf_token' value='{csrf_esc}'>"
                            f"<input type='hidden' name='project_id' value='{pid_esc}'>"
                            f"<input type='hidden' name='entity_id' value='{eid_esc}'>"
                            f"<input type='hidden' name='rev' value='{rev_esc}'>"
                            f"<input type='hidden' name='digest' value='{dig_esc}'>"
                            f"<select name='approval_kind'>{options_html}</select><br>"
                            f"<input type='text' name='reason' required placeholder='Reason (required)' style='width:14rem;margin-top:.25rem;'><br>"
                            f"<button type='submit' style='margin-top:.25rem;'>Confirm</button>"
                            f"</form></td></tr>"
                        )
                    parts.append("</tbody></table>")
        return _owner_page("EFER Owner Console", "".join(parts))


@app.post("/owner/approve")
async def owner_approve(request: FastAPIRequest):
    form = await _parse_form(request)
    reason = form.get("reason", "").strip()
    if not reason:
        raise HTTPException(400, "Reason is required")
    try:
        project_id = UUID(form.get("project_id", ""))
        entity_id = UUID(form.get("entity_id", ""))
        rev = int(form.get("rev", ""))
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, "Invalid form parameters") from exc
    digest = form.get("digest", "").strip()
    approval_kind = form.get("approval_kind", "normative_approval").strip()
    supplied_csrf = form.get("csrf_token", "")

    with transaction(project_id) as conn:
        session = _resolve_owner_web_session(conn, request)
        if session is None:
            raise HTTPException(403, "Owner web UI session required")
        session_token, principal = session
        expected_csrf = csrf_token_for(session_token)
        if not hmac.compare_digest(supplied_csrf, expected_csrf):
            raise HTTPException(403, "Invalid CSRF token")
        if approval_kind not in OWNER_ONLY_OPS | DELEGABLE_OPS or approval_kind == "revocation":
            raise HTTPException(422, "Unsupported approval_kind for owner web form")
        record_approval(
            conn,
            project_id,
            entity_id,
            principal,
            rev=rev,
            digest=digest,
            approval_kind=approval_kind,
            reason=reason,
        )
    return RedirectResponse(url=f"/owner?project_id={project_id}", status_code=303, headers=_owner_html_headers())


@app.post("/validate/ears")
def validate_ears_endpoint(request: EarsValidateRequest):
    """Stateless advisory EARS validation; never mutates registry state."""
    return validate_ears(
        text=request.text,
        language=request.language,
        profile_version=request.profile_version,
        target=request.target,
    )


ui_dist = Path(__file__).parent / "ui-dist"
if ui_dist.is_dir():
    app.mount("/ui", StaticFiles(directory=ui_dist, html=True), name="ui")
