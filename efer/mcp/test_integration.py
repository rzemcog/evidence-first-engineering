"""Exercise the MCP protocol against an explicitly supplied synthetic EFER store."""

import asyncio
import json
import os
import sys
from pathlib import Path
from uuid import uuid4

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


EXPECTED = {
    "efer_list_projects", "efer_list_entities", "efer_get_entity",
    "efer_list_revisions", "efer_get_revision", "efer_check_project",
    "efer_get_task_evidence_chain", "efer_get_task_obligations",
    "efer_reverse_trace", "efer_entity_impact",
    "efer_register_project", "efer_create_entity", "efer_append_revision",
}


async def run(api_url: str):
    params = StdioServerParameters(
        command=sys.executable,
        args=[str(Path(__file__).with_name("server.py"))],
        env={**os.environ, "EFER_API_URL": api_url},
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = (await session.list_tools()).tools
            assert {tool.name for tool in tools} == EXPECTED

            async def call(tool_name, **args):
                result = await session.call_tool(tool_name, args)
                assert not result.isError, result
                data = result.structuredContent
                if isinstance(data, dict) and set(data) == {"result"}:
                    return data["result"]
                return data

            async def reject(tool_name, expected, **args):
                result = await session.call_tool(tool_name, args)
                assert result.isError, result
                message = "\n".join(getattr(block, "text", "") for block in result.content)
                assert expected in message, message

            suffix = uuid4().hex
            first = await call("efer_register_project", name=f"Synthetic MCP A {suffix}")
            second = await call("efer_register_project", name=f"Synthetic MCP B {suffix}")
            project = first["id"]
            other = second["id"]
            projects = await call("efer_list_projects")
            assert first in projects and second in projects

            source_id = str(uuid4())
            provenance = {"source": "synthetic", "nested": {"revision": 1}}
            source_args = dict(project_id=project, entity_id=source_id, kind="source",
                               content={"title": "Источник", "values": [1, True, None]},
                               provenance=provenance)
            await reject("efer_create_entity", "approved", **source_args, normative_status="approved")
            assert await call("efer_list_entities", project_id=project) == []
            source = await call("efer_create_entity", **source_args, normative_status="informational")
            assert source["entity_id"] == source_id and source["rev"] == 1
            assert source["provenance"] == provenance and source["content"] == source_args["content"]
            assert source["normative_status"] == "informational" and len(source["digest"]) == 64

            link = {"target_id": source_id, "target_rev": 1, "rel_type": "derived_from"}
            requirement = await call("efer_create_entity", project_id=project, kind="requirement",
                                     content={"title": "Draft requirement"}, provenance=provenance, links=[link])
            entity = requirement["entity_id"]
            assert requirement["normative_status"] == "draft" and requirement["links"] == [link]
            before = await call("efer_get_entity", project_id=project, entity_id=entity)
            assert before["latest"] == requirement and before["approved"] is None
            assert len(await call("efer_list_entities", project_id=project)) == 2
            assert await call("efer_get_revision", project_id=project, entity_id=entity, rev=1) == requirement

            append_args = dict(project_id=project, entity_id=entity, base_rev=1,
                               content={"title": "Next draft", "text": "line 1\nline 2"},
                               provenance=provenance, links=[link])
            for status in ("approved", "retired", "superseded"):
                await reject("efer_append_revision", status, **append_args, normative_status=status)
            assert len(await call("efer_list_revisions", project_id=project, entity_id=entity)) == 1
            revision = await call("efer_append_revision", **append_args)
            assert revision["rev"] == 2 and revision["base_rev"] == 1 and revision["links"] == [link]
            await reject("efer_append_revision", "409", **append_args)
            await reject("efer_append_revision", "stale_base", **append_args)
            history = await call("efer_list_revisions", project_id=project, entity_id=entity)
            assert [item["rev"] for item in history] == [1, 2]
            assert history[0]["digest"] == requirement["digest"] and history[1]["digest"] == revision["digest"]
            assert await call("efer_get_revision", project_id=project, entity_id=entity, rev=1) == requirement
            decision = await call("efer_create_entity", project_id=project, kind="decision",
                                  content={"title": "Draft decision"}, provenance=provenance, links=[link])
            assert decision["kind"] == "decision" and decision["normative_status"] == "draft"
            task = await call("efer_create_entity", project_id=project, kind="task",
                              content={"title": "Draft task"}, provenance=provenance,
                              links=[{"target_id": decision["entity_id"], "target_rev": 1, "rel_type": "implements"}])
            assert task["kind"] == "task" and task["normative_status"] == "draft"
            assert (await call("efer_get_entity", project_id=project, entity_id=decision["entity_id"]))["latest"] == decision
            assert (await call("efer_get_entity", project_id=project, entity_id=task["entity_id"]))["latest"] == task
            criterion = await call(
                "efer_create_entity",
                project_id=project,
                kind="acceptance_criterion",
                content={"title": "Draft acceptance criterion"},
                provenance=provenance,
                links=[{"target_id": entity, "target_rev": 2, "rel_type": "verifies"}],
            )
            assert criterion["kind"] == "acceptance_criterion" and criterion["normative_status"] == "draft"
            obligation = await call(
                "efer_create_entity",
                project_id=project,
                kind="evidence_obligation",
                content={"title": "Draft evidence obligation"},
                provenance=provenance,
                links=[{"target_id": criterion["entity_id"], "target_rev": 1, "rel_type": "supports"}],
            )
            assert obligation["kind"] == "evidence_obligation" and obligation["normative_status"] == "draft"
            await reject(
                "efer_create_entity",
                "403",
                project_id=project,
                kind="policy",
                content={"title": "Unauthorized policy"},
                provenance=provenance,
            )
            await reject("efer_get_entity", "404", project_id=other, entity_id=entity)
            await reject("efer_create_entity", "409", project_id=other, kind="requirement",
                         content={"title": "Cross-project link"}, provenance=provenance, links=[link])
            assert await call("efer_list_entities", project_id=other) == []
            check = await call("efer_check_project", project_id=project)
            assert check["findings"] == [] and check["open_conflicts"] == []
            assert check["revisions_checked"] == 7
            print(json.dumps({"result": "MCP_INTEGRATION_PASS", "tools": sorted(EXPECTED)}))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Supply the URL of an isolated synthetic EFER store; this test writes data.")
    asyncio.run(run(sys.argv[1]))
