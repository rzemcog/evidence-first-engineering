"""Local stdio MCP adapter for the EFER HTTP API."""

import json
import os
from typing import Annotated, Any, Literal
from uuid import UUID

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from pydantic import BaseModel, ConfigDict, Field, StringConstraints


mcp = FastMCP("EFER")
API_URL = os.environ.get("EFER_API_URL", "http://127.0.0.1:8000")
MCP_TOKEN = os.environ.get("EFER_MCP_TOKEN")
Kind = Literal[
    "source", "intent", "term", "requirement", "evidence_ref",
    "check_action", "check_result", "evidence", "decision", "task",
    "policy", "acceptance_criterion", "evidence_obligation", "idea",
]
DraftStatus = Literal["draft", "informational"]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
PositiveRevision = Annotated[int, Field(gt=0)]


class Link(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_id: UUID
    target_rev: PositiveRevision
    rel_type: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    rationale: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)] | None = None


def request(method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
    headers = {}
    if MCP_TOKEN and MCP_TOKEN.strip():
        headers["Authorization"] = f"Bearer {MCP_TOKEN.strip()}"
    try:
        with httpx.Client(base_url=API_URL, timeout=15, trust_env=False) as client:
            response = client.request(method, path, json=payload, headers=headers or None)
    except httpx.RequestError as exc:
        raise ToolError(f"EFER transport error: {exc}") from exc
    if not response.is_success:
        raise ToolError(f"EFER HTTP {response.status_code}: {response.text}")
    try:
        return response.json()
    except ValueError as exc:
        raise ToolError(f"EFER HTTP {response.status_code}: invalid JSON response") from exc


def entity_path(project_id: UUID, entity_id: UUID) -> str:
    return f"/projects/{project_id}/entities/{entity_id}"


def revision_payload(
    base_rev: int,
    content: dict[str, Any],
    provenance: dict[str, Any],
    normative_status: DraftStatus,
    links: list[Link] | None,
) -> dict[str, Any]:
    # Keep the write boundary even if these functions are called outside MCP validation.
    if normative_status not in ("draft", "informational"):
        raise ToolError("EFER MCP permits only draft or informational revisions")
    payload = {
        "base_rev": base_rev,
        "content": content,
        "provenance": provenance,
        "normative_status": normative_status,
        "links": [link.model_dump(mode="json", exclude_none=True) for link in links or []],
    }
    try:
        json.dumps(payload, allow_nan=False, ensure_ascii=False).encode("utf-8")
    except (ValueError, TypeError, UnicodeError) as exc:
        raise ToolError("EFER revision requires finite UTF-8 JSON") from exc
    return payload


@mcp.tool()
def efer_list_projects() -> list[dict[str, Any]]:
    """List registered projects with their stable IDs."""
    return request("GET", "/projects")


@mcp.tool()
def efer_list_entities(project_id: UUID) -> list[dict[str, Any]]:
    """List entities in one project, including head and approved revision numbers."""
    return request("GET", f"/projects/{project_id}/entities")


@mcp.tool()
def efer_get_entity(project_id: UUID, entity_id: UUID) -> dict[str, Any]:
    """Read an entity's latest revision, last approved revision and approval record."""
    return request("GET", entity_path(project_id, entity_id))


@mcp.tool()
def efer_list_revisions(project_id: UUID, entity_id: UUID) -> list[dict[str, Any]]:
    """List the entity's historical revisions and their digests."""
    return request("GET", entity_path(project_id, entity_id) + "/revisions")


@mcp.tool()
def efer_get_revision(project_id: UUID, entity_id: UUID, rev: PositiveRevision) -> dict[str, Any]:
    """Read one exact historical revision and its digest."""
    return request("GET", entity_path(project_id, entity_id) + f"/revisions/{rev}")


@mcp.tool()
def efer_check_project(project_id: UUID) -> dict[str, Any]:
    """Read project integrity findings, potential impacts and open conflicts."""
    return request("GET", f"/projects/{project_id}/check")


@mcp.tool()
def efer_get_task_evidence_chain(project_id: UUID, task_id: UUID) -> dict[str, Any]:
    """Read the evidence chain (obligations, criteria, check actions, results, evidence, approvals) for a task."""
    return request("GET", f"/projects/{project_id}/tasks/{task_id}/evidence-chain")


@mcp.tool()
def efer_get_task_obligations(
    project_id: UUID,
    task_id: UUID,
    policy_id: UUID | None = None,
    policy_rev: PositiveRevision | None = None,
) -> dict[str, Any]:
    """Compute applicable policy obligations and satisfaction status for a task (read-only)."""
    params = []
    if policy_id is not None:
        params.append(f"policy_id={policy_id}")
    if policy_rev is not None:
        params.append(f"policy_rev={policy_rev}")
    query = ("?" + "&".join(params)) if params else ""
    return request("GET", f"/projects/{project_id}/tasks/{task_id}/obligations{query}")


@mcp.tool()
def efer_reverse_trace(
    project_id: UUID,
    entity_id: UUID,
    rev: PositiveRevision,
    max_depth: Annotated[int, Field(ge=1, le=5)] = 3,
) -> dict[str, Any]:
    """Trace incoming revision links to (entity_id, rev) transitively up to max_depth (1..5)."""
    return request(
        "GET",
        entity_path(project_id, entity_id) + f"/revisions/{rev}/reverse-trace?max_depth={max_depth}",
    )


@mcp.tool()
def efer_entity_impact(project_id: UUID, entity_id: UUID) -> dict[str, Any]:
    """Find latest-revision dependents referencing stale or current revisions of an entity."""
    return request("GET", entity_path(project_id, entity_id) + "/impact")


@mcp.tool()
def efer_register_project(name: Name) -> dict[str, Any]:
    """Register a project through the HTTP API. List existing projects before registering."""
    return request("POST", "/projects", {"name": name})


@mcp.tool()
def efer_create_entity(
    project_id: UUID,
    kind: Kind,
    content: dict[str, Any],
    provenance: dict[str, Any],
    normative_status: DraftStatus = "draft",
    links: list[Link] | None = None,
    entity_id: UUID | None = None,
    base_rev: Literal[0] = 0,
) -> dict[str, Any]:
    """Create a draft or informational entity. Links pin exact revisions in this project."""
    payload = revision_payload(base_rev, content, provenance, normative_status, links)
    payload["kind"] = kind
    if entity_id is not None:
        payload["id"] = str(entity_id)
    return request("POST", f"/projects/{project_id}/entities", payload)


@mcp.tool()
def efer_append_revision(
    project_id: UUID,
    entity_id: UUID,
    base_rev: PositiveRevision,
    content: dict[str, Any],
    provenance: dict[str, Any],
    normative_status: DraftStatus = "draft",
    links: list[Link] | None = None,
) -> dict[str, Any]:
    """Append a complete draft or informational revision at the supplied base_rev, including all desired links. A stale base is an error; reread before proposing a new revision."""
    payload = revision_payload(base_rev, content, provenance, normative_status, links)
    return request("POST", entity_path(project_id, entity_id) + "/revisions", payload)


if __name__ == "__main__":
    mcp.run(transport="stdio")
