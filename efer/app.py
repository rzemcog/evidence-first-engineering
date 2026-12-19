"""Experimental EFER HTTP service. Project scope is not user authentication."""

import hashlib
import json
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import psycopg
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from psycopg import errors
from psycopg.rows import dict_row
from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints

app = FastAPI(title="EFER", version="0.1.0", description="Experimental, non-normative registry")
Kind = Literal[
    "source", "intent", "term", "requirement", "evidence_ref",
    "check_action", "check_result", "evidence", "decision", "task"
]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Relation = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Digest = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProjectRequest(Request):
    name: Name


class Link(Request):
    target_id: UUID
    target_rev: int = Field(gt=0)
    rel_type: Relation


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
    asserted_by: Name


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


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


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
        (link.model_dump(mode="json") for link in request.links),
        key=lambda link: (link["target_id"], link["target_rev"], link["rel_type"]),
    )
    if len({canonical(link) for link in links}) != len(links):
        raise HTTPException(422, "Duplicate link")
    return links


def append_revision(conn, entity, request):
    project_id, entity_id, head = entity["project_id"], entity["id"], entity["head_rev"]
    if request.base_rev != head:
        raise HTTPException(409, {"code": "stale_base", "current_rev": head})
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
            """INSERT INTO revision_links (project_id,from_id,from_rev,to_id,to_rev,rel_type)
            VALUES (%s,%s,%s,%s,%s,%s)""",
            (project_id, entity_id, rev, link["target_id"], link["target_rev"], link["rel_type"]),
        )
    conn.execute(
        "UPDATE entities SET head_rev=%s WHERE project_id=%s AND id=%s",
        (rev, project_id, entity_id),
    )
    return {**payload, "digest": digest}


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
def create_entity(project_id: UUID, request: EntityRequest):
    if request.base_rev != 0:
        raise HTTPException(409, "New entity requires base_rev=0")
    try:
        with transaction(project_id) as conn:
            entity = conn.execute(
                "INSERT INTO entities (project_id,id,kind) VALUES (%s,%s,%s) RETURNING *",
                (project_id, request.id, request.kind),
            ).fetchone()
            return append_revision(conn, entity, request)
    except errors.UniqueViolation as exc:
        raise HTTPException(409, "Entity ID already exists in project") from exc


@app.post("/projects/{project_id}/entities/{entity_id}/revisions", status_code=201)
def create_revision(project_id: UUID, entity_id: UUID, request: RevisionRequest):
    with transaction(project_id) as conn:
        entity = read_entity(conn, project_id, entity_id, lock=True)
        return append_revision(conn, entity, request)


@app.get("/projects/{project_id}/entities")
def list_entities(project_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        return conn.execute(
            """SELECT e.id,e.kind,e.head_rev,
                (SELECT max(a.rev) FROM approvals a WHERE a.project_id=e.project_id
                AND a.entity_id=e.id) AS approved_rev,
                (SELECT r.payload::jsonb->>'normative_status' FROM revisions r
                 WHERE (r.project_id,r.entity_id,r.rev)=(e.project_id,e.id,e.head_rev)) AS normative_status
            FROM entities e WHERE e.project_id=%s ORDER BY e.id""", (project_id,)
        ).fetchall()


@app.get("/projects/{project_id}/entities/{entity_id}")
def get_entity(project_id: UUID, entity_id: UUID):
    with transaction(project_id, readonly=True) as conn:
        entity = read_entity(conn, project_id, entity_id)
        approval = conn.execute(
            """SELECT rev,digest,asserted_by FROM approvals WHERE project_id=%s
            AND entity_id=%s ORDER BY rev DESC LIMIT 1""", (project_id, entity_id),
        ).fetchone()
        approved = None
        if approval:
            approved = revision_view(read_revision(conn, project_id, entity_id, approval["rev"]))
        return {
            "latest": revision_view(read_revision(conn, project_id, entity_id, entity["head_rev"])),
            "approved": approved,
            "approval": approval,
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
def approve(project_id: UUID, entity_id: UUID, request: ApprovalRequest):
    with transaction(project_id) as conn:
        entity = read_entity(conn, project_id, entity_id, lock=True)
        if request.rev != entity["head_rev"]:
            raise HTTPException(409, {"code": "stale_approval", "current_rev": entity["head_rev"]})
        revision = read_revision(conn, project_id, entity_id, request.rev)
        if revision["digest"] != request.digest or sha256(revision["payload"]) != request.digest:
            raise HTTPException(409, "Revision digest mismatch")
        try:
            return conn.execute(
                """INSERT INTO approvals (project_id,entity_id,rev,digest,asserted_by)
                VALUES (%s,%s,%s,%s,%s) RETURNING rev,digest,asserted_by""",
                (project_id, entity_id, request.rev, request.digest, request.asserted_by),
            ).fetchone()
        except errors.UniqueViolation as exc:
            raise HTTPException(409, "Revision already approved") from exc


@app.get("/projects/{project_id}/check")
def check(project_id: UUID):
    """Report integrity, potential term impacts and open conflicts without altering state."""
    with transaction(project_id, readonly=True) as conn:
        revisions = conn.execute(
            """SELECT r.entity_id,r.rev,r.payload,r.digest,e.kind
            FROM revisions r JOIN entities e ON (e.project_id,e.id)=(r.project_id,r.entity_id)
            WHERE r.project_id=%s ORDER BY r.entity_id,r.rev""", (project_id,),
        ).fetchall()
        links = conn.execute(
            """SELECT l.from_id,l.from_rev,l.to_id,l.to_rev,l.rel_type,
                r.rev AS target_exists,e.kind AS target_kind,e.head_rev AS target_head
            FROM revision_links l
            LEFT JOIN revisions r ON (r.project_id,r.entity_id,r.rev)=(l.project_id,l.to_id,l.to_rev)
            LEFT JOIN entities e ON (e.project_id,e.id)=(l.project_id,l.to_id)
            WHERE l.project_id=%s ORDER BY l.from_id,l.from_rev,l.to_id,l.to_rev,l.rel_type""",
            (project_id,),
        ).fetchall()
        entity_rows = conn.execute(
            """SELECT e.id,e.head_rev,(SELECT max(a.rev) FROM approvals a
            WHERE (a.project_id,a.entity_id)=(e.project_id,e.id)) AS approved_rev
            FROM entities e WHERE e.project_id=%s""", (project_id,),
        ).fetchall()
        approval_rows = conn.execute(
            """SELECT a.entity_id,a.rev,a.digest AS approval_digest,
                r.digest AS revision_digest,r.payload AS revision_payload
            FROM approvals a LEFT JOIN revisions r
            ON (r.project_id,r.entity_id,r.rev)=(a.project_id,a.entity_id,a.rev)
            WHERE a.project_id=%s ORDER BY a.entity_id,a.rev""", (project_id,),
        ).fetchall()
        entity_heads = {row["id"]: row for row in entity_rows}
        link_map = {}
        findings = []
        impacts = []
        valid_approvals = set()
        conflicts = {}
        for approval in approval_rows:
            if approval["revision_digest"] is None:
                findings.append({"code": "broken_approval", "entity_id": approval["entity_id"],
                                 "rev": approval["rev"]})
            elif (approval["approval_digest"] != approval["revision_digest"]
                  or sha256(approval["revision_payload"]) != approval["approval_digest"]):
                findings.append({"code": "approval_digest_mismatch",
                                 "entity_id": approval["entity_id"], "rev": approval["rev"]})
            else:
                valid_approvals.add((approval["entity_id"], approval["rev"]))
        for link in links:
            key = (link["from_id"], link["from_rev"])
            link_map.setdefault(key, []).append({
                "target_id": str(link["to_id"]), "target_rev": link["to_rev"],
                "rel_type": link["rel_type"],
            })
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
            title = next((content[field].strip() for field in
                          ("title", "name", "term", "text", "statement", "description")
                          if isinstance(content.get(field), str) and content[field].strip()), str(key[0]))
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
                "open_conflicts": list(conflicts.values())}


ui_dist = Path(__file__).parent / "ui-dist"
if ui_dist.is_dir():
    app.mount("/ui", StaticFiles(directory=ui_dist, html=True), name="ui")
