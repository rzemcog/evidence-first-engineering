"""Run in the API container, using only newly registered synthetic projects."""
import concurrent.futures
import hashlib
import http.cookiejar
import json
import os
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from uuid import uuid4

import psycopg
from psycopg import errors

BASE = "http://127.0.0.1:8000"
ADMIN_DSN = (
    os.environ.get("EFER_ADMIN_DSN")
    or os.environ.get("DATABASE_ADMIN_URL")
    or "postgresql://postgres:postgres@localhost:5432/efer"
)


def token_hash(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_subject(kind: str, display_name: str, channel: str) -> tuple[str, str]:
    subject_id = str(uuid4())
    credential_id = str(uuid4())
    raw_token = secrets.token_urlsafe(32)
    with psycopg.connect(ADMIN_DSN) as conn:
        with conn.transaction():
            conn.execute(
                "INSERT INTO subjects (id, kind, display_name) VALUES (%s, %s, %s)",
                (subject_id, kind, display_name),
            )
            conn.execute(
                """INSERT INTO subject_credentials (id, subject_id, token_hash, channel)
                   VALUES (%s, %s, %s, %s)""",
                (credential_id, subject_id, token_hash(raw_token), channel),
            )
    return subject_id, raw_token


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 260_000)
    return f"pbkdf2_sha256$260000${salt.hex()}${digest.hex()}"


def create_password_owner(username: str, display_name: str, password: str) -> str:
    subject_id = str(uuid4())
    pw_hash = hash_password(password)
    with psycopg.connect(ADMIN_DSN) as conn:
        with conn.transaction():
            conn.execute(
                """INSERT INTO subjects (id, kind, display_name, username, password_hash)
                   VALUES (%s, 'human_owner', %s, %s, %s)""",
                (subject_id, display_name, username, pw_hash),
            )
    return subject_id


def create_mandate(
    project_id: str,
    subject_id: str,
    operation: str,
    target_kind: str,
    granted_by_subject_id: str | None = None,
) -> str:
    mandate_id = str(uuid4())
    with psycopg.connect(ADMIN_DSN) as conn:
        with conn.transaction():
            conn.execute(
                """INSERT INTO mandates (
                       id, project_id, subject_id, operation, target_kind, granted_by_subject_id
                   ) VALUES (%s, %s, %s, %s, %s, %s)""",
                (mandate_id, project_id, subject_id, operation, target_kind, granted_by_subject_id),
            )
    return mandate_id


def call(path, body=None, expected=200, token=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(BASE + path, data=data, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            status, value = response.status, json.load(response)
    except urllib.error.HTTPError as error:
        status, value = error.code, json.load(error)
    assert status == expected, (path, expected, status, value)
    return value


def new_project(name):
    return call("/projects", {"name": name}, 201)["id"]


def entity(pid, kind, text, links=None, expected=201, eid=None, normative_status=None, token=None):
    body = {"kind": kind, "base_rev": 0, "content": {"text": text},
            "provenance": {"synthetic": True}, "normative_status": normative_status,
            "links": links or []}
    if eid:
        body["id"] = eid
    return call(f"/projects/{pid}/entities", body, expected, token=token)


def link(revision, rel_type):
    return {"target_id": revision["entity_id"], "target_rev": revision["rev"],
            "rel_type": rel_type}


def revision(pid, eid, base, text, links=None, expected=201, normative_status=None, token=None):
    return call(f"/projects/{pid}/entities/{eid}/revisions", {
        "base_rev": base, "content": {"text": text},
        "provenance": {"synthetic": True}, "normative_status": normative_status,
        "links": links or []}, expected, token=token)


def approve(
    pid,
    record,
    expected=201,
    digest=None,
    token=None,
    approval_kind="normative_approval",
    reason=None,
    revokes_event_id=None,
    asserted_by="synthetic tester",
):
    body = {
        "rev": record["rev"],
        "digest": digest or record["digest"],
        "asserted_by": asserted_by,
        "approval_kind": approval_kind,
    }
    if reason is not None:
        body["reason"] = reason
    if revokes_event_id is not None:
        body["revokes_event_id"] = revokes_event_id
    return call(f"/projects/{pid}/entities/{record['entity_id']}/approvals", body, expected, token=token)


def sql_scope(conn, pid):
    conn.execute("SELECT set_config('efer.project_id', %s, true)", (pid,))


def expect_db_error(pid, sql, args, expected):
    try:
        with psycopg.connect() as conn:
            sql_scope(conn, pid)
            conn.execute(sql, args)
    except expected:
        return
    raise AssertionError(f"database unexpectedly allowed: {sql}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _owner_opener():
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), _NoRedirect()), jar


def _form_call(opener, path, data=None, method=None):
    encoded = None if data is None else urllib.parse.urlencode(data).encode("utf-8")
    headers = {"Content-Type": "application/x-www-form-urlencoded"} if data is not None else {}
    req = urllib.request.Request(BASE + path, data=encoded, headers=headers, method=method)
    try:
        with opener.open(req, timeout=15) as resp:
            return resp.status, resp.read().decode("utf-8"), resp.headers
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode("utf-8"), err.headers


def initial():
    _, owner_cli_token = create_subject("human_owner", "Synthetic Owner CLI", "owner_cli")
    a, b = new_project("Synthetic A"), new_project("Synthetic B")
    source = entity(a, "source", "synthetic source")
    assert source["normative_status"] is None
    intent = entity(a, "intent", "synthetic intent", [link(source, "derived_from")])
    term = entity(a, "term", "term definition v1")
    req = entity(a, "requirement", "synthetic requirement",
                 [link(intent, "derived_from"), link(term, "uses_term")],
                 normative_status="candidate")
    evidence_ref = entity(a, "evidence_ref", "external synthetic digest")
    action = entity(a, "check_action", "synthetic check", [link(req, "checks")])
    result = entity(a, "check_result", "synthetic outcome", [link(action, "result_of")])
    entity(a, "evidence", "synthetic evidence",
           [link(result, "A_rel"), link(result, "a_rel"), link(evidence_ref, "references")])
    foreign = entity(b, "source", "second project only")
    req_id, foreign_id = req["entity_id"], foreign["entity_id"]
    assert len(call(f"/projects/{a}/entities")) == 8
    assert len(call(f"/projects/{b}/entities")) == 1
    call(f"/projects/{a}/entities/{foreign_id}", expected=404)
    call(f"/projects/{a}/entities/{foreign_id}/revisions/1", expected=404)
    call(f"/projects/{a}/entities/{foreign_id}/revisions", expected=404)
    call(f"/projects/{a}/entities/{foreign_id}/revisions", {
        "base_rev": 1, "content": {}, "provenance": {}}, 404)
    entity(a, "intent", "cross project", [link(foreign, "forbidden")], 409)
    entity(a, "intent", "broken link",
           [{"target_id": str(uuid4()), "target_rev": 1, "rel_type": "missing"}], 409)
    assert len(call(f"/projects/{a}/entities")) == 8

    approve(a, req, 403)
    approve(a, req, 409, "0" * 64, token=owner_cli_token)
    approve(a, req, token=owner_cli_token)
    term2 = revision(a, term["entity_id"], 1, "term definition v2")
    draft = revision(a, req_id, 1, "draft", [link(term, "uses_term")],
                     normative_status="candidate")
    view = call(f"/projects/{a}/entities/{req_id}")
    assert view["approved"]["digest"] == req["digest"]
    assert view["latest"]["digest"] == draft["digest"]
    assert view["approved"]["normative_status"] == "candidate"
    assert view["latest"]["normative_status"] == "candidate"
    assert len(view["approval_events"]) == 1
    assert call(f"/projects/{a}/entities/{req_id}/revisions/1") == req
    assert call(f"/projects/{a}/entities/{req_id}/revisions") == [
        {key: record[key] for key in ("rev", "digest", "normative_status")}
        for record in (req, draft)
    ]
    summary = next(item for item in call(f"/projects/{a}/entities") if item["id"] == req_id)
    assert (summary["head_rev"], summary["approved_rev"], summary["normative_status"]) == (2, 1, "candidate")
    check = call(f"/projects/{a}/check")
    assert check["integrity"] == "pass", check
    assert not any(item["code"].startswith("approval_") or item["code"] == "broken_approval"
                   for item in check["findings"])
    assert any(i["entity_id"] == req_id and i["is_approved"]
               and i["latest_term_rev"] == term2["rev"] for i in check["term_impacts"])
    assert call(f"/projects/{a}/check") == check
    approve(a, req, 409, token=owner_cli_token)

    def contender(text):
        path = f"/projects/{a}/entities/{req_id}/revisions"
        body = {"base_rev": 2, "content": {"text": text}, "provenance": {}}
        try:
            return call(path, body, 201)["rev"]
        except AssertionError as error:
            info = error.args[0]
            assert info[2] == 409 and info[3]["detail"]["code"] == "stale_base", info
            return "stale"

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(contender, ["concurrent A", "concurrent B"]))
    assert sorted(map(str, results)) == ["3", "stale"], results
    assert call(f"/projects/{a}/entities/{req_id}")["approved"]["rev"] == 1

    with psycopg.connect() as conn:
        assert conn.execute("SELECT count(*) FROM entities").fetchone()[0] == 0
        sql_scope(conn, a)
        assert conn.execute("SELECT count(*) FROM entities WHERE project_id=%s", (b,)).fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM entities").fetchone()[0] == 8
    expect_db_error(a, "INSERT INTO entities(project_id,id,kind) VALUES(%s,%s,'source')",
                    (b, str(uuid4())), errors.InsufficientPrivilege)
    expect_db_error(a, "UPDATE revisions SET payload='tampered' WHERE entity_id=%s",
                    (req_id,), errors.InsufficientPrivilege)
    expect_db_error(a, "DELETE FROM revisions WHERE entity_id=%s",
                    (req_id,), errors.InsufficientPrivilege)
    expect_db_error(a, "INSERT INTO approvals(project_id,entity_id,rev,digest,asserted_by) VALUES(%s,%s,3,%s,'synthetic')",
                    (a, req_id, "0" * 64), errors.ForeignKeyViolation)

    # Prove the composite FK rejects a cross-project link within a new revision.
    try:
        with psycopg.connect() as conn:
            sql_scope(conn, a)
            conn.execute("INSERT INTO revisions(project_id,entity_id,rev,payload,digest) VALUES(%s,%s,4,'{}',%s)",
                         (a, req_id, "0" * 64))
            conn.execute("INSERT INTO revision_links VALUES(%s,%s,4,%s,1,'cross_project')",
                         (a, req_id, foreign_id))
    except errors.ForeignKeyViolation:
        pass
    else:
        raise AssertionError("database accepted cross-project link")
    assert call(f"/projects/{a}/entities/{req_id}")["latest"]["rev"] == 3
    assert call(f"/projects/{a}/check")["integrity"] == "pass"
    return {"a": a, "b": b, "req": req_id, "foreign": foreign_id, "digest": req["digest"]}


def persistence(state):
    a, b, req_id = state["a"], state["b"], state["req"]
    projects = {p["id"] for p in call("/projects")}
    assert {a, b} <= projects
    view = call(f"/projects/{a}/entities/{req_id}")
    assert view["latest"]["rev"] == 3
    assert view["approved"]["rev"] == 1 and view["approved"]["digest"] == state["digest"]
    assert len(call(f"/projects/{a}/entities")) == 8
    assert len(call(f"/projects/{b}/entities")) == 1
    call(f"/projects/{a}/entities/{state['foreign']}", expected=404)
    assert call(f"/projects/{a}/check")["integrity"] == "pass"
    print("PERSISTENCE_PASS")


def conflicts():
    _, owner_cli_token = create_subject("human_owner", "Synthetic Owner CLI", "owner_cli")
    a, b = new_project("Synthetic conflicts A"), new_project("Synthetic conflicts B")
    target = entity(a, "requirement", "synthetic target")

    def create(title, status=None, normative="draft", category=True, links=None):
        content = {"title": title}
        if category:
            content["category"] = "conflict"
        if status is not None:
            content["resolution_status"] = status
        return call(f"/projects/{a}/entities", {
            "kind": "requirement", "base_rev": 0, "content": content,
            "provenance": {"synthetic": True}, "normative_status": normative,
            "links": links or []}, 201)

    missing = create("Missing resolution", normative="approved")
    approve(a, missing, token=owner_cli_token)
    unknown = create("Unknown resolution", "unknown")
    retired = create("Retired conflict", normative="retired")
    superseded = create("Superseded conflict", normative="superseded")
    draft = create("Unapproved closure", "resolved")
    asserted = create("Status without approval", "resolved", "approved")
    linked = create("Link-only conflict", category=False, links=[link(target, "conflicts_with")])
    closed = create("Confirmed closure", "not_a_conflict")
    approve(a, closed, expected=409, digest="0" * 64, token=owner_cli_token)
    approve(a, closed, token=owner_cli_token)
    reopened = create("Previously confirmed", "resolved")
    approve(a, reopened, token=owner_cli_token)
    next_rev = call(f"/projects/{a}/entities/{reopened['entity_id']}/revisions", {
        "base_rev": 1, "content": {"title": "Latest draft", "category": "conflict",
                                     "resolution_status": "resolved"},
        "provenance": {"synthetic": True}, "normative_status": "draft", "links": []}, 201)
    expected = {r["entity_id"]: r["rev"] for r in
                (missing, unknown, retired, superseded, draft, asserted, linked, next_rev)}
    report = call(f"/projects/{a}/check")
    assert report["integrity"] == "pass" and report["findings"] == []
    assert {r["entity_id"]: r["rev"] for r in report["open_conflicts"]} == expected
    assert next(r for r in report["open_conflicts"] if r["entity_id"] == next_rev["entity_id"])["title"] == "Latest draft"
    assert next(r for r in report["open_conflicts"] if r["entity_id"] == linked["entity_id"])["links"] == [link(target, "conflicts_with")]
    assert call(f"/projects/{b}/check")["open_conflicts"] == []
    approve(a, draft, token=owner_cli_token)
    approve(a, next_rev, token=owner_cli_token)
    del expected[draft["entity_id"]]
    del expected[next_rev["entity_id"]]
    assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
    stripped = call(f"/projects/{a}/entities/{linked['entity_id']}/revisions", {
        "base_rev": 1, "content": {"title": "Markers removed"},
        "provenance": {"synthetic": True}, "normative_status": "draft", "links": []}, 201)
    expected[linked["entity_id"]] = stripped["rev"]
    report = call(f"/projects/{a}/check")
    assert {r["entity_id"]: r["rev"] for r in report["open_conflicts"]} == expected
    assert next(r for r in report["open_conflicts"] if r["entity_id"] == linked["entity_id"])["links"] == [link(target, "conflicts_with")]
    approve(a, stripped, token=owner_cli_token)
    assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
    closure = call(f"/projects/{a}/entities/{linked['entity_id']}/revisions", {
        "base_rev": 2, "content": {"title": "Explicit closure", "resolution_status": "resolved"},
        "provenance": {"synthetic": True}, "normative_status": "draft", "links": []}, 201)
    expected[linked["entity_id"]] = closure["rev"]
    assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
    approve(a, closure, token=owner_cli_token)
    del expected[linked["entity_id"]]
    assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
    category_and_link = create("Both markers", links=[link(target, "conflicts_with")])
    expected[category_and_link["entity_id"]] = 1
    for marked in (unknown, category_and_link):
        removed = call(f"/projects/{a}/entities/{marked['entity_id']}/revisions", {
            "base_rev": 1, "content": {"title": "Markers removed"},
            "provenance": {"synthetic": True}, "normative_status": "draft", "links": []}, 201)
        expected[marked["entity_id"]] = removed["rev"]
        assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
        approve(a, removed, token=owner_cli_token)
        assert {r["entity_id"]: r["rev"] for r in call(f"/projects/{a}/check")["open_conflicts"]} == expected
    print("CONFLICTS_PASS")


def decision_and_task():
    project = new_project("Synthetic decision/task")
    source = entity(project, "source", "synthetic source for decision/task")
    decision = entity(
        project,
        "decision",
        "synthetic decision draft",
        [link(source, "derived_from")],
        normative_status="draft",
    )
    task = entity(
        project,
        "task",
        "synthetic task draft",
        [link(decision, "implements")],
        normative_status="draft",
    )
    assert decision["kind"] == "decision" and decision["normative_status"] == "draft"
    assert task["kind"] == "task" and task["normative_status"] == "draft"
    decision_view = call(f"/projects/{project}/entities/{decision['entity_id']}")
    task_view = call(f"/projects/{project}/entities/{task['entity_id']}")
    assert decision_view["latest"] == decision and decision_view["approved"] is None
    assert task_view["latest"] == task and task_view["approved"] is None
    assert len(call(f"/projects/{project}/entities")) == 3
    report = call(f"/projects/{project}/check")
    assert report["integrity"] == "pass", report
    assert report["findings"] == [] and report["open_conflicts"] == []
    assert report["revisions_checked"] == 3
    print("DECISION_AND_TASK_PASS")


def authority_and_owner_ui():
    owner_cli_id, owner_cli_token = create_subject("human_owner", "Owner CLI", "owner_cli")
    _, owner_web_token = create_subject("human_owner", "Owner Web", "owner_web_ui")
    agent_id, agent_token = create_subject("agent", "MCP Agent", "mcp")

    project = new_project("Synthetic Authority")
    req = entity(project, "requirement", "req <script>alert(1)</script>", normative_status="draft")
    criterion = entity(
        project,
        "acceptance_criterion",
        "Must verify behavior",
        [link(req, "verifies")],
        normative_status="draft",
    )
    obligation = entity(
        project,
        "evidence_obligation",
        "Provide integration log",
        [link(criterion, "supports")],
        normative_status="draft",
    )
    assert criterion["kind"] == "acceptance_criterion"
    assert obligation["kind"] == "evidence_obligation"

    # Fail-closed 403 for unauthenticated and MCP agent attempts on normative approval & policy writes.
    approve(project, req, expected=403)
    approve(project, req, expected=403, token=agent_token)
    entity(project, "policy", "unauthorized policy", expected=403)
    entity(project, "policy", "agent policy", expected=403, token=agent_token)
    policy = entity(project, "policy", "owner policy v1", normative_status="draft", token=owner_cli_token)
    revision(project, policy["entity_id"], 1, "agent policy rev", expected=403, token=agent_token)
    policy_v2 = revision(project, policy["entity_id"], 1, "owner policy v2", token=owner_cli_token)
    assert policy_v2["rev"] == 2

    # Delegable technical_verification requires a mandate for non-owner subjects.
    approve(project, req, expected=403, token=agent_token, approval_kind="technical_verification")
    create_mandate(project, agent_id, "technical_verification", "requirement", granted_by_subject_id=owner_cli_id)
    ver_event = approve(
        project,
        req,
        expected=201,
        token=agent_token,
        approval_kind="technical_verification",
        reason="automated check passed",
    )
    assert ver_event["channel"] == "mcp"
    assert ver_event["approval_kind"] == "technical_verification"
    # Mandate does not grant normative_approval or other target kinds.
    approve(project, req, expected=403, token=agent_token, approval_kind="normative_approval")
    approve(project, criterion, expected=403, token=agent_token, approval_kind="technical_verification")

    # Multiple approval events coexist on the same revision.
    norm_event = approve(
        project,
        req,
        expected=201,
        token=owner_cli_token,
        approval_kind="normative_approval",
        reason="owner approved",
    )
    view = call(f"/projects/{project}/entities/{req['entity_id']}")
    assert view["approved"]["rev"] == 1
    assert len(view["approval_events"]) == 2

    # Revocation clears active normative approval and allows re-approval.
    approve(
        project,
        req,
        expected=403,
        token=agent_token,
        approval_kind="revocation",
        revokes_event_id=norm_event["event_id"],
    )
    rev_event = approve(
        project,
        req,
        expected=201,
        token=owner_cli_token,
        approval_kind="revocation",
        reason="reopened after review",
        revokes_event_id=norm_event["event_id"],
    )
    assert rev_event["revokes_event_id"] == norm_event["event_id"]
    view = call(f"/projects/{project}/entities/{req['entity_id']}")
    assert view["approved"] is None and view["approval"] is None
    assert len(view["approval_events"]) == 3
    renorm = approve(
        project,
        req,
        expected=201,
        token=owner_cli_token,
        approval_kind="normative_approval",
        reason="re-approved",
    )
    assert renorm["event_id"] != norm_event["event_id"]
    assert call(f"/projects/{project}/entities/{req['entity_id']}")["approved"]["rev"] == 1

    # Owner Web UI flow: login -> dashboard (escaped HTML) -> CSRF & reason checks -> approve.
    opener, _ = _owner_opener()
    status, _, headers = _form_call(opener, "/owner")
    assert status == 303 and headers["Location"].endswith("/owner/login")

    status, _, _ = _form_call(opener, "/owner/login", {"token": agent_token})
    assert status == 403

    status, _, headers = _form_call(opener, "/owner/login", {"token": owner_web_token})
    assert status == 303 and headers["Location"] == "/owner"
    set_cookie = headers.get("Set-Cookie", "")
    assert "httponly" in set_cookie.lower() and "samesite=strict" in set_cookie.lower()

    status, body, _ = _form_call(opener, f"/owner?project_id={project}")
    assert status == 200
    assert "<script>" not in body
    csrf_match = re.search(r"name='csrf_token' value='([0-9a-f]{64})'", body)
    assert csrf_match, "CSRF token missing from owner UI form"
    csrf_token = csrf_match.group(1)

    status, _, _ = _form_call(opener, "/owner/approve", {
        "csrf_token": "0" * 64,
        "project_id": project,
        "entity_id": criterion["entity_id"],
        "rev": str(criterion["rev"]),
        "digest": criterion["digest"],
        "approval_kind": "normative_approval",
        "reason": "bad csrf",
    })
    assert status == 403

    status, _, _ = _form_call(opener, "/owner/approve", {
        "csrf_token": csrf_token,
        "project_id": project,
        "entity_id": criterion["entity_id"],
        "rev": str(criterion["rev"]),
        "digest": criterion["digest"],
        "approval_kind": "normative_approval",
        "reason": "   ",
    })
    assert status == 400

    status, _, headers = _form_call(opener, "/owner/approve", {
        "csrf_token": csrf_token,
        "project_id": project,
        "entity_id": criterion["entity_id"],
        "rev": str(criterion["rev"]),
        "digest": criterion["digest"],
        "approval_kind": "normative_approval",
        "reason": "Approved via owner web UI",
    })
    assert status == 303 and f"project_id={project}" in headers["Location"]
    crit_view = call(f"/projects/{project}/entities/{criterion['entity_id']}")
    assert crit_view["approved"]["rev"] == 1
    assert crit_view["approval"]["channel"] == "owner_web_ui"
    assert crit_view["approval"]["reason"] == "Approved via owner web UI"

    report = call(f"/projects/{project}/check")
    assert report["integrity"] == "pass", report
    print("AUTHORITY_AND_OWNER_UI_PASS")


def owner_password_auth():
    # Ensure at least one active owner exists so /owner/setup is locked.
    username = f"owner_{uuid4().hex[:10]}"
    password = f"Secur3!{secrets.token_urlsafe(8)}"
    owner_id = create_password_owner(username, "Password Owner", password)

    project = new_project("Synthetic Password Owner Auth")
    req = entity(project, "requirement", "req for password login approval", normative_status="draft")

    opener, _ = _owner_opener()

    # /owner/setup must be blocked once an active human_owner exists.
    status, _, headers = _form_call(opener, "/owner/setup")
    assert status == 303 and headers["Location"].endswith("/owner/login")

    status, _, _ = _form_call(opener, "/owner/setup", {
        "username": f"attacker_{uuid4().hex[:8]}",
        "display_name": "Attacker",
        "password": "password123",
        "password_confirm": "password123",
    })
    assert status == 403

    # /owner/login shows username+password form plus collapsible token login.
    status, body, _ = _form_call(opener, "/owner/login")
    assert status == 200
    assert "name='username'" in body and "name='password'" in body
    assert "<details" in body and "name='token'" in body

    # Wrong password rejected with 403.
    status, _, _ = _form_call(opener, "/owner/login", {
        "username": username,
        "password": "wrong-password",
    })
    assert status == 403

    # Valid username + password issues a password_session cookie and redirects to /owner.
    status, _, headers = _form_call(opener, "/owner/login", {
        "username": username,
        "password": password,
    })
    assert status == 303 and headers["Location"] == "/owner"
    set_cookie = headers.get("Set-Cookie", "")
    assert "httponly" in set_cookie.lower() and "samesite=strict" in set_cookie.lower()

    with psycopg.connect(ADMIN_DSN) as conn:
        cred = conn.execute(
            """SELECT channel, auth_assurance, expires_at
               FROM subject_credentials
               WHERE subject_id = %s
               ORDER BY created_at DESC
               LIMIT 1""",
            (owner_id,),
        ).fetchone()
    assert cred is not None
    assert cred[0] == "owner_web_ui"
    assert cred[1] == "password_session"
    assert cred[2] is not None

    # Authenticated session can open /owner and approve via CSRF-protected form.
    status, body, _ = _form_call(opener, f"/owner?project_id={project}")
    assert status == 200
    csrf_match = re.search(r"name='csrf_token' value='([0-9a-f]{64})'", body)
    assert csrf_match, "CSRF token missing from owner UI form"
    csrf_token = csrf_match.group(1)

    status, _, headers = _form_call(opener, "/owner/approve", {
        "csrf_token": csrf_token,
        "project_id": project,
        "entity_id": req["entity_id"],
        "rev": str(req["rev"]),
        "digest": req["digest"],
        "approval_kind": "normative_approval",
        "reason": "Approved after password login",
    })
    assert status == 303 and f"project_id={project}" in headers["Location"]

    req_view = call(f"/projects/{project}/entities/{req['entity_id']}")
    assert req_view["approved"]["rev"] == 1
    assert req_view["approval"]["channel"] == "owner_web_ui"
    assert req_view["approval"]["reason"] == "Approved after password login"

    print("OWNER_PASSWORD_AUTH_PASS")


def tasks_policies_obligations():
    _, owner_cli_token = create_subject("human_owner", "Owner CLI P19-25", "owner_cli")
    _, agent_token = create_subject("agent", "Agent P19-25", "mcp")
    project = new_project("Synthetic Tasks Policies Obligations")

    # Package 20: external source provenance validation (fail-closed 422).
    call(f"/projects/{project}/entities", {
        "kind": "source",
        "base_rev": 0,
        "content": {"title": "External doc without provenance", "url": "https://example.org/doc"},
        "provenance": {"origin_type": "external"},
        "links": [],
    }, expected=422)
    call(f"/projects/{project}/entities", {
        "kind": "source",
        "base_rev": 0,
        "content": {"title": "External doc missing sha256/gap", "url": "https://example.org/doc"},
        "provenance": {
            "origin_type": "external",
            "locator": "https://example.org/doc",
            "captured_at": "2026-12-19T00:00:00Z",
        },
        "links": [],
    }, expected=422)
    ext_sha = call(f"/projects/{project}/entities", {
        "kind": "source",
        "base_rev": 0,
        "content": {"title": "External doc with sha256", "url": "https://example.org/doc-sha"},
        "provenance": {
            "origin_type": "external",
            "locator": "https://example.org/doc-sha",
            "captured_at": "2026-12-19T00:00:00Z",
            "sha256": "a" * 64,
        },
        "links": [],
    }, expected=201)
    ext_gap = call(f"/projects/{project}/entities", {
        "kind": "evidence_ref",
        "base_rev": 0,
        "content": {"title": "External ref with gap_reason", "uri": "https://example.org/doc-gap"},
        "provenance": {
            "origin_type": "external",
            "uri": "https://example.org/doc-gap",
            "captured_at": "2026-12-19T00:00:00Z",
            "gap_reason": "upstream digest unavailable",
        },
        "links": [],
    }, expected=201)
    assert ext_sha["kind"] == "source" and ext_gap["kind"] == "evidence_ref"

    # Existing simple local source still works unchanged.
    entity(project, "source", "Simple local source")

    # Package 21: versioned task category membership.
    call(f"/projects/{project}/entities", {
        "kind": "task",
        "base_rev": 0,
        "content": {"title": "Bad category", "category": "   "},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=422)
    task_a = call(f"/projects/{project}/entities", {
        "kind": "task",
        "base_rev": 0,
        "content": {"title": "Task A", "category": "cat_a"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    task_b = call(f"/projects/{project}/entities", {
        "kind": "task",
        "base_rev": 0,
        "content": {"title": "Task B", "categories": ["cat_b"]},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    task_c = call(f"/projects/{project}/entities", {
        "kind": "task",
        "base_rev": 0,
        "content": {"title": "Task C (reclassified)", "category": "cat_old"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    task_c_v2 = call(f"/projects/{project}/entities/{task_c['entity_id']}/revisions", {
        "base_rev": 1,
        "content": {"title": "Task C (reclassified)", "category": "cat_new"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    assert call(f"/projects/{project}/entities/{task_c['entity_id']}/revisions/1")["content"]["category"] == "cat_old"
    assert task_c_v2["content"]["category"] == "cat_new"

    # Package 19: task_events lifecycle & AD-012 guards.
    # Non-task entity rejected with 400.
    call(f"/projects/{project}/tasks/{ext_sha['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 1, "state": "planned",
    }, expected=400)
    call(f"/projects/{project}/tasks/{task_a['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 1, "state": "planned",
    }, expected=201)
    call(f"/projects/{project}/tasks/{task_a['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 1, "state": "running",
    }, expected=201)
    call(f"/projects/{project}/tasks/{task_a['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 1, "state": "rejected", "reason": "missing evidence",
    }, expected=201)
    # Continuing rejected attempt_no=1 must fail with 409.
    call(f"/projects/{project}/tasks/{task_a['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 1, "state": "running",
    }, expected=409)
    # New attempt_no=2 succeeds.
    call(f"/projects/{project}/tasks/{task_a['entity_id']}/events", {
        "task_rev": 1, "attempt_no": 2, "state": "running",
    }, expected=201)
    # cancelled is terminal within its attempt.
    call(f"/projects/{project}/tasks/{task_c['entity_id']}/events", {
        "task_rev": 2, "attempt_no": 1, "state": "cancelled", "reason": "superseded",
    }, expected=201)
    call(f"/projects/{project}/tasks/{task_c['entity_id']}/events", {
        "task_rev": 2, "attempt_no": 1, "state": "running",
    }, expected=409)
    events_view = call(f"/projects/{project}/tasks/{task_a['entity_id']}/events")
    assert events_view["current_state"] == "running"
    assert events_view["current_attempt_no"] == 2
    assert len(events_view["attempts"]) == 2

    # Packages 23 & 24: criterion_ref validation & evidence-chain with stale detection.
    call(f"/projects/{project}/entities", {
        "kind": "acceptance_criterion",
        "base_rev": 0,
        "content": {"title": "Bad ref", "criterion_ref": "bad-format"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=422)
    crit_v1 = call(f"/projects/{project}/entities", {
        "kind": "acceptance_criterion",
        "base_rev": 0,
        "content": {"title": "Crit A", "criterion_ref": "PROC-01@1#C1"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    action_a = call(f"/projects/{project}/entities", {
        "kind": "check_action",
        "base_rev": 0,
        "content": {"title": "Run check A", "criterion_ref": "PROC-01@1#C1"},
        "provenance": {"synthetic": True},
        "links": [link(crit_v1, "checks")],
    }, expected=201)
    result_a = call(f"/projects/{project}/entities", {
        "kind": "check_result",
        "base_rev": 0,
        "content": {"title": "Result A", "criterion_ref": "PROC-01@1#C1"},
        "provenance": {"synthetic": True},
        "links": [link(action_a, "result_of")],
    }, expected=201)
    ev_a = call(f"/projects/{project}/entities", {
        "kind": "evidence",
        "base_rev": 0,
        "content": {"title": "Evidence A", "criterion_ref": "PROC-01@1#C1"},
        "provenance": {"synthetic": True},
        "links": [link(result_a, "supports")],
    }, expected=201)

    # Package 22: versioned policy & selective impact/pause.
    policy_v1 = call(f"/projects/{project}/entities", {
        "kind": "policy",
        "base_rev": 0,
        "content": {
            "title": "Health Policy v1",
            "category_obligations": {
                "cat_a": [{"obligation_id": "ob_a", "criterion_ref": "PROC-01@1#C1"}],
                "cat_b": [{"obligation_id": "ob_b", "criterion_ref": "PROC-02@1#C1"}],
            },
        },
        "provenance": {"synthetic": True},
        "normative_status": "draft",
        "links": [],
    }, expected=201, token=owner_cli_token)
    assert call(f"/projects/{project}/policies/active") == []
    assert len(call(f"/projects/{project}/policies/active?include_drafts=true")) == 1
    approve(project, policy_v1, token=owner_cli_token)
    assert len(call(f"/projects/{project}/policies/active")) == 1

    # Package 25: before linking evidence, obligation for task_a is missing.
    ob_missing = call(f"/projects/{project}/tasks/{task_a['entity_id']}/obligations")
    assert ob_missing["obligations"][0]["status"] == "missing", ob_missing

    # Link task_a rev 2 to crit_v1 + evidence chain -> satisfied.
    task_a_v2 = call(f"/projects/{project}/entities/{task_a['entity_id']}/revisions", {
        "base_rev": 1,
        "content": {"title": "Task A", "category": "cat_a"},
        "provenance": {"synthetic": True},
        "links": [link(crit_v1, "requires"), link(ev_a, "evidenced_by")],
    }, expected=201)
    assert task_a_v2["rev"] == 2

    chain_fresh = call(f"/projects/{project}/tasks/{task_a['entity_id']}/evidence-chain")
    assert chain_fresh["has_stale"] is False
    assert len(chain_fresh["obligations"]) == 1
    assert len(chain_fresh["check_actions"]) == 1
    assert len(chain_fresh["check_results"]) == 1
    assert len(chain_fresh["evidence"]) == 1

    ob_satisfied = call(f"/projects/{project}/tasks/{task_a['entity_id']}/obligations")
    assert ob_satisfied["obligations"][0]["status"] == "satisfied", ob_satisfied

    # Advance crit_v1 to rev 2 so link to rev 1 is detected as stale.
    call(f"/projects/{project}/entities/{crit_v1['entity_id']}/revisions", {
        "base_rev": 1,
        "content": {"title": "Crit A v2", "criterion_ref": "PROC-01@2#C1"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    chain_stale = call(f"/projects/{project}/tasks/{task_a['entity_id']}/evidence-chain")
    assert chain_stale["has_stale"] is True, chain_stale
    assert len(chain_stale["stale_links"]) >= 1

    # Policy v2 changes only cat_a; cat_b is unaffected.
    policy_v2 = call(f"/projects/{project}/entities/{policy_v1['entity_id']}/revisions", {
        "base_rev": 1,
        "content": {
            "title": "Health Policy v2",
            "category_obligations": {
                "cat_a": [
                    {"obligation_id": "ob_a", "criterion_ref": "PROC-01@1#C1"},
                    {"obligation_id": "ob_a2", "criterion_ref": "PROC-01@2#C1"},
                ],
                "cat_b": [{"obligation_id": "ob_b", "criterion_ref": "PROC-02@1#C1"}],
            },
        },
        "provenance": {"synthetic": True},
        "normative_status": "draft",
        "links": [],
    }, expected=201, token=owner_cli_token)

    # apply_pause=True without owner/mandate fails with 403.
    call(f"/projects/{project}/policies/{policy_v1['entity_id']}/impact", {
        "new_rev": policy_v2["rev"],
        "apply_pause": True,
    }, expected=403, token=agent_token)

    impact = call(f"/projects/{project}/policies/{policy_v1['entity_id']}/impact", {
        "new_rev": policy_v2["rev"],
        "apply_pause": True,
        "reason": "Policy v2 updated cat_a obligations",
    }, expected=200, token=owner_cli_token)
    assert impact["affected_categories"] == ["cat_a"], impact
    assert [t["entity_id"] for t in impact["affected_tasks"]] == [task_a["entity_id"]], impact
    assert task_b["entity_id"] in [t["entity_id"] for t in impact["unaffected_tasks"]], impact
    assert impact["paused_task_ids"] == [task_a["entity_id"]], impact

    # Task A is paused_policy_change; Task B is untouched.
    assert call(f"/projects/{project}/tasks/{task_a['entity_id']}/events")["current_state"] == "paused_policy_change"
    assert call(f"/projects/{project}/tasks/{task_b['entity_id']}/events")["current_state"] is None

    # Package 25: after pause, obligations report paused_policy_change.
    ob_paused = call(f"/projects/{project}/tasks/{task_a['entity_id']}/obligations")
    assert ob_paused["obligations"][0]["status"] == "paused_policy_change", ob_paused

    # Querying draft policy v2 explicitly works via ?policy_id=...&policy_rev=...
    ob_draft = call(
        f"/projects/{project}/tasks/{task_a['entity_id']}/obligations"
        f"?policy_id={policy_v1['entity_id']}&policy_rev={policy_v2['rev']}"
    )
    assert len(ob_draft["obligations"]) == 2

    print("TASKS_POLICIES_OBLIGATIONS_PASS")


def ears_validator():
    # EN canonical EARS patterns -> pass.
    en_cases = [
        ("The registry shall retain revisions.", "ubiquitous"),
        ("When a revision is submitted, the registry shall return its identifier.", "event_driven"),
        ("While the queue is empty, the service shall display zero.", "state_driven"),
        ("If the digest differs, then the service shall reject the request.", "unwanted"),
        ("Where export is enabled, the service shall expose an export action.", "optional"),
        ("While review is open, when a draft arrives, the service shall display its identifier.", "complex"),
    ]
    for text, expected_pattern in en_cases:
        res = call("/validate/ears", {"text": text, "language": "en", "target": "req-en"}, 200)
        assert res["status"] == "pass", (text, res)
        assert res["advisory"] is True
        assert res["pattern"] == expected_pattern, (text, res)
        assert res["diagnostics"] == [], (text, res)
        assert res["validator_version"] == "0.1.0"
        assert res["profile_version"] == "1.0"
        assert res["language"] == "en"
        assert res["target"] == "req-en"

    # RU canonical EARS patterns -> pass.
    ru_cases = [
        ("Система должна сохранять редакции.", "ubiquitous"),
        ("Реестр обязан фиксировать автора.", "ubiquitous"),
        ("Когда поступает редакция, реестр должен вернуть её идентификатор.", "event_driven"),
        ("При поступлении запроса система должна вернуть ответ.", "event_driven"),
        ("Пока очередь пуста, система должна показывать ноль.", "state_driven"),
        ("Если digest отличается, то система должна отклонить запрос.", "unwanted"),
        ("Там, где включён экспорт, система должна отображать кнопку экспорта.", "optional"),
        ("Если включена опция экспорта, система должна отображать действие экспорта.", "optional"),
        ("Пока открыт обзор, если digest отличается, то система должна отклонить экспорт.", "complex"),
    ]
    for text, expected_pattern in ru_cases:
        res = call("/validate/ears", {"text": text, "language": "ru"}, 200)
        assert res["status"] == "pass", (text, res)
        assert res["advisory"] is True
        assert res["pattern"] == expected_pattern, (text, res)
        assert res["diagnostics"] == [], (text, res)

    # Vague words -> warn.
    for text in (
        "The registry shall respond quickly.",
        "The service shall provide a fast user-friendly view, etc., as appropriate.",
    ):
        res = call("/validate/ears", {"text": text, "language": "en"}, 200)
        assert res["status"] == "warn", (text, res)
        assert any(d["code"] == "VAGUE_TERM" for d in res["diagnostics"]), res

    for text in (
        "Система должна быстро и удобно отображать данные.",
        "Реестр должен по возможности корректно сохранять поля и т.д.",
    ):
        res = call("/validate/ears", {"text": text, "language": "ru"}, 200)
        assert res["status"] == "warn", (text, res)
        assert any(d["code"] == "VAGUE_TERM" for d in res["diagnostics"]), res

    # Too long requirement -> warn.
    long_text = "The registry shall " + " ".join(["store"] * 40) + " records."
    res_long = call("/validate/ears", {"text": long_text, "language": "en"}, 200)
    assert res_long["status"] == "warn", res_long
    assert any(d["code"] == "TOO_LONG" for d in res_long["diagnostics"]), res_long

    # Empty / unstructured / missing modal / missing then / unsupported language -> fail.
    for payload, expected_code in (
        ({"text": "", "language": "ru"}, "EMPTY"),
        ({"text": "   ", "language": "en"}, "EMPTY"),
        ({"text": "Just some unstructured note.", "language": "en"}, "MISSING_OBLIGATION"),
        ({"text": "Произвольная заметка без структуры.", "language": "ru"}, "MISSING_OBLIGATION"),
        ({"text": "The registry retains revisions.", "language": "en"}, "MISSING_OBLIGATION"),
        ({"text": "If the digest differs, the service shall reject it.", "language": "en"}, "MISSING_THEN"),
        ({"text": "Если digest отличается, система должна отклонить запрос.", "language": "ru"}, "MISSING_THEN"),
        ({"text": "Das Register muss Revisionen speichern.", "language": "de"}, "UNSUPPORTED_LANGUAGE"),
    ):
        res = call("/validate/ears", payload, 200)
        assert res["status"] == "fail", (payload, res)
        assert res["advisory"] is True
        assert any(d["code"] == expected_code for d in res["diagnostics"]), (payload, res)

    print("EARS_VALIDATOR_PASS")


def trace_impact_withdraw_ideas():
    _, owner_cli_token = create_subject("human_owner", "Owner CLI P33-67", "owner_cli")
    _, agent_token = create_subject("agent", "Agent P33-67", "mcp")
    project = new_project("Synthetic Trace Impact Withdraw Ideas")

    # Package 67: idea kind & idea_status validation.
    call(f"/projects/{project}/entities", {
        "kind": "idea",
        "base_rev": 0,
        "content": {"title": "Invalid idea status", "idea_status": "unknown_status"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=422)
    idea = call(f"/projects/{project}/entities", {
        "kind": "idea",
        "base_rev": 0,
        "content": {"title": "Promising idea", "idea_status": "captured"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    assert idea["kind"] == "idea" and idea["content"]["idea_status"] == "captured"

    # Package 46: scoped glossary (+ global).
    term_global = call(f"/projects/{project}/entities", {
        "kind": "term",
        "base_rev": 0,
        "content": {"term": "Traceability", "definition": "Ability to follow links", "scope": "global"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    term_ui = call(f"/projects/{project}/entities", {
        "kind": "term",
        "base_rev": 0,
        "content": {"term": "Card", "definition": "UI summary panel", "scope": "ui"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    term_default = call(f"/projects/{project}/entities", {
        "kind": "term",
        "base_rev": 0,
        "content": {"term": "ProjectTerm", "definition": "Default project scope"},
        "provenance": {"synthetic": True},
        "links": [],
    }, expected=201)
    glossary_all = call(f"/projects/{project}/glossary")
    assert len(glossary_all) == 3
    glossary_ui = call(f"/projects/{project}/glossary?scope=ui")
    ui_ids = {t["entity_id"] for t in glossary_ui}
    assert ui_ids == {term_ui["entity_id"], term_global["entity_id"]}, glossary_ui
    glossary_ui_only = call(f"/projects/{project}/glossary?scope=ui&include_global=false")
    assert {t["entity_id"] for t in glossary_ui_only} == {term_ui["entity_id"]}, glossary_ui_only
    default_entry = next(t for t in glossary_all if t["entity_id"] == term_default["entity_id"])
    assert default_entry["latest"]["scope"] == "project"
    assert default_entry["normative_force"] == "draft"

    # Package 44: links with rationale + package 67 promoted_from link.
    intent_v1 = entity(project, "intent", "Core intent v1")
    req_v1 = call(f"/projects/{project}/entities", {
        "kind": "requirement",
        "base_rev": 0,
        "content": {"text": "Req derived from intent and idea"},
        "provenance": {"synthetic": True},
        "normative_status": "draft",
        "links": [
            {
                "target_id": intent_v1["entity_id"],
                "target_rev": 1,
                "rel_type": "derived_from",
                "rationale": "Intent explicitly requires this safeguard",
            },
            {
                "target_id": idea["entity_id"],
                "target_rev": 1,
                "rel_type": "promoted_from",
                "rationale": "Promoted from captured idea after triage",
            },
        ],
    }, expected=201)
    req_view = call(f"/projects/{project}/entities/{req_v1['entity_id']}")
    assert any(l.get("rationale") == "Intent explicitly requires this safeguard" for l in req_view["latest"]["links"])
    req_rev_view = call(f"/projects/{project}/entities/{req_v1['entity_id']}/revisions/1")
    assert any(l.get("rationale") == "Promoted from captured idea after triage" for l in req_rev_view["links"])

    task_v1 = call(f"/projects/{project}/entities", {
        "kind": "task",
        "base_rev": 0,
        "content": {"title": "Implement req"},
        "provenance": {"synthetic": True},
        "links": [
            {
                "target_id": req_v1["entity_id"],
                "target_rev": 1,
                "rel_type": "implements",
                "rationale": "Tracks delivery of requirement v1",
            }
        ],
    }, expected=201)

    # Package 49: reverse trace (direct & transitive + rationale).
    rt_v1 = call(f"/projects/{project}/entities/{intent_v1['entity_id']}/revisions/1/reverse-trace?max_depth=3")
    assert rt_v1["is_target_stale"] is False
    assert rt_v1["head_rev"] == 1
    depth1 = [d for d in rt_v1["dependents"] if d["depth"] == 1]
    depth2 = [d for d in rt_v1["dependents"] if d["depth"] == 2]
    assert len(depth1) == 1 and depth1[0]["entity_id"] == req_v1["entity_id"]
    assert depth1[0]["rationale"] == "Intent explicitly requires this safeguard"
    assert len(depth2) == 1 and depth2[0]["entity_id"] == task_v1["entity_id"]
    assert depth2[0]["rationale"] == "Tracks delivery of requirement v1"

    # Packages 47 & 48: intent_impact and requirement_impact detect stale dependents.
    intent_v2 = revision(project, intent_v1["entity_id"], 1, "Core intent v2")
    assert intent_v2["rev"] == 2
    intent_imp = call(f"/projects/{project}/entities/{intent_v1['entity_id']}/impact")
    assert intent_imp["impact_kind"] == "intent_impact"
    assert intent_imp["head_rev"] == 2
    assert len(intent_imp["stale_dependents"]) == 1
    assert intent_imp["stale_dependents"][0]["entity_id"] == req_v1["entity_id"]
    assert intent_imp["current_dependents"] == []

    rt_stale = call(f"/projects/{project}/entities/{intent_v1['entity_id']}/revisions/1/reverse-trace")
    assert rt_stale["is_target_stale"] is True
    assert rt_stale["dependents"][0]["is_stale"] is True

    # Package 33 & 35: has_unapproved_draft and withdrawal (owner-only).
    before_approve = call(f"/projects/{project}/entities/{req_v1['entity_id']}")
    assert before_approve["has_unapproved_draft"] is True
    assert before_approve["normative_force"] == "draft"

    approve(project, req_v1, expected=201, token=owner_cli_token)
    after_approve = call(f"/projects/{project}/entities/{req_v1['entity_id']}")
    assert after_approve["has_unapproved_draft"] is False
    assert after_approve["normative_force"] == "active"

    # Advancing requirement creates unapproved draft and triggers requirement_impact on task_v1.
    req_v2 = revision(project, req_v1["entity_id"], 1, "Req v2 updated", [link(intent_v2, "derived_from")])
    after_rev = call(f"/projects/{project}/entities/{req_v1['entity_id']}")
    assert after_rev["has_unapproved_draft"] is True
    assert after_rev["normative_force"] == "active"

    req_imp = call(f"/projects/{project}/entities/{req_v1['entity_id']}/impact")
    assert req_imp["impact_kind"] == "requirement_impact"
    assert req_imp["head_rev"] == 2
    assert len(req_imp["stale_dependents"]) == 1
    assert req_imp["stale_dependents"][0]["entity_id"] == task_v1["entity_id"]

    # Withdrawal is owner-only: 403 for agent, 201 for human_owner.
    approve(
        project,
        req_v2,
        expected=403,
        token=agent_token,
        approval_kind="withdrawal",
        reason="unauthorized withdrawal",
    )
    approve(
        project,
        req_v2,
        expected=201,
        token=owner_cli_token,
        approval_kind="withdrawal",
        reason="Superseded by new architecture",
    )
    after_withdraw = call(f"/projects/{project}/entities/{req_v1['entity_id']}")
    assert after_withdraw["normative_force"] == "withdrawn"

    report = call(f"/projects/{project}/check")
    assert report["integrity"] == "pass", report
    assert report["findings"] == [], report
    print("TRACE_IMPACT_WITHDRAW_IDEAS_PASS")


if __name__ == "__main__":
    if sys.argv[1] == "initial":
        print(json.dumps(initial()))
    elif sys.argv[1] == "conflicts":
        conflicts()
    elif sys.argv[1] == "decision_and_task":
        decision_and_task()
    elif sys.argv[1] == "authority_and_owner_ui":
        authority_and_owner_ui()
    elif sys.argv[1] == "owner_password_auth":
        owner_password_auth()
    elif sys.argv[1] == "tasks_policies_obligations":
        tasks_policies_obligations()
    elif sys.argv[1] == "ears_validator":
        ears_validator()
    elif sys.argv[1] == "trace_impact_withdraw_ideas":
        trace_impact_withdraw_ideas()
    else:
        persistence(json.loads(sys.argv[2]))
