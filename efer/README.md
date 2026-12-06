# EFER v0.1

Experimental / non-normative. This is a minimal reusable registry service, not a normative EFE storage format. Its implementation can evolve independently of D-* decisions.

One API dynamically registers multiple projects. Each revision has a stable project/entity identifier, revision number, canonical JSON payload, SHA-256 digest and provenance. Typed links pin exact target revisions. The model distinguishes source, intent, term, requirement, evidence reference, check action, check result and evidence. These kinds share a revision mechanism; the API does not assert that a check or referenced evidence is valid simply because its record exists.

Each revision may carry a free-form `normative_status` value independently of its entity kind. The value is descriptive and is included in the revision digest. Provenance, evidence classification and `normative_status` do not create an approval. Approval remains a separate explicit assertion bound to the exact current revision and digest.

PostgreSQL transactions lock the entity head to reject concurrent stale base revisions. Composite foreign keys and row-level security constrain access and links to the current project. The runtime database role cannot update or delete revision records, links or approvals. The read-only check verifies approval-to-revision digest consistency. A term change reports potential impacts on current and approved revisions without rewriting their pins. A new draft leaves the last approved revision in force. Approval is an explicit recorded assertion for the exact current revision and digest; the asserted identity is caller-supplied. The localhost API currently has no authentication or per-user authorization. Do not expose it to untrusted clients. Project scope provides record isolation, not authentication. PostgreSQL is not published to the host.

## Run locally

The development Compose project is named `efer`. Reuse this stack and its external volume for subsequent development deployments. Create the volume and a local, ignored `.env` file with independent passwords once. For example, in PowerShell:

```powershell
docker volume create efer-data-local
@(
  'EFER_VOLUME=efer-data-local'
  "EFER_DB_ADMIN_PASSWORD=$([guid]::NewGuid().ToString('N'))"
  "EFER_DB_PASSWORD=$([guid]::NewGuid().ToString('N'))"
  'EFER_PORT=8000'
) | Set-Content -Encoding ascii .env
docker compose up -d --build --wait
```

Open http://127.0.0.1:8000/ui/ for the read-only project registry interface and http://127.0.0.1:8000/docs for the API schema. The UI supports project selection, entity filters, exact revision links, history and side-by-side revision comparison. Use the same volume and passwords on subsequent starts. Update the development stack with `docker compose up -d --build --wait`. Database initialization runs once for an empty volume. Recreating containers with `docker compose down` followed by `docker compose up -d --wait` preserves data. The volume is independent of the source tree. No schema migration mechanism is provided yet.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /health | Readiness |
| POST / GET | /projects | Register / list project identifiers |
| POST / GET | /projects/{project_id}/entities | Create / list project entities |
| GET | /projects/{project_id}/entities/{entity_id} | Latest and approved revisions |
| POST | /projects/{project_id}/entities/{entity_id}/revisions | Append revision with exact base_rev |
| GET | /projects/{project_id}/entities/{entity_id}/revisions | Ordered revision summaries and digests |
| GET | /projects/{project_id}/entities/{entity_id}/revisions/{rev} | Immutable historical revision |
| POST | /projects/{project_id}/entities/{entity_id}/approvals | Record exact revision and digest approval |
| GET | /projects/{project_id}/check | Read-only integrity, potential term impacts and open conflicts |

Entity creation accepts kind, optional UUID id, base_rev=0, content, provenance, optional normative_status and optional links. An append accepts base_rev, content, provenance, optional normative_status and optional links; supply the complete desired revision, including all links. A link contains target_id, target_rev and rel_type. Project ID comes from the route; cross-project target fields are rejected. An approval contains rev, digest and asserted_by. A stale base or missing target returns 409. Unknown project-scoped entities return 404.

`open_conflicts` lists the latest revision of each entity with an unresolved conflict, first identified by `content.category: conflict` or an outgoing `conflicts_with` link. Later revisions without those markers retain the open conflict and its pinned related links. Missing or unknown `content.resolution_status` remains open. `resolved` and `not_a_conflict` close a conflict only with a separate matching approval of that exact revision and digest and no detected integrity defect on the revision. A new conflict marker after closure reopens it unless that revision also meets the closure conditions. Normative status is independent. A resolution changing a normative decision must also follow D-010 and reference the separately confirmed exact revision of the decision. Conflict reporting does not change `integrity`, `findings` or term impacts.

## Local MCP adapter

The Python stdio adapter exposes nine EFER tools over the HTTP API. It requires `uv` and a compatible Python installation. Start it from the `efer/` directory with:

```powershell
uv run --no-project --with-requirements mcp/requirements.txt python mcp/server.py
```

Configure the equivalent command and absolute file paths in the MCP client. `EFER_API_URL` defaults to `http://127.0.0.1:8000`. The adapter uses the existing HTTP service and does not connect to PostgreSQL.

| Access | Tools |
| --- | --- |
| Read | `efer_list_projects`, `efer_list_entities`, `efer_get_entity`, `efer_list_revisions`, `efer_get_revision`, `efer_check_project` |
| Write | `efer_register_project`, `efer_create_entity`, `efer_append_revision` |

Entity and revision writes require content and provenance, preserve exact revision links and accept only `draft` or `informational` normative status. An append requires the current `base_rev` and the complete intended revision. HTTP errors, including `409 stale_base`, are returned as tool errors without automatic retry. Project registration creates a new project; list existing projects before registering to avoid duplicates.

The adapter exposes no approval tool. D-010 still requires separate user acceptance of the exact normative revision. This tool boundary does not authenticate callers or secure the underlying localhost HTTP API against direct access. Do not expose the HTTP service to untrusted clients.

With a separate synthetic test stack, run `uv run --no-project --with-requirements mcp/requirements.txt python mcp/test_integration.py http://127.0.0.1:18089` (replace the URL with that stack's address). The test creates synthetic projects and checks all nine tools through the stdio protocol, draft-only validation, revision history, stale-base errors and project isolation. Do not run it against a store in which synthetic records are unacceptable.

## Verification scope

The synthetic integration script checks API semantics, database scope, immutable history, revision concurrency and persistence across container recreation. It creates two new synthetic projects. For routine development, avoid creating separate Compose stacks for each run. Run the synthetic test on the development stack only when synthetic records are acceptable; otherwise temporarily use an isolated test volume and remove the test containers afterward, preserving volumes with data that must be retained. Run `docker compose exec -T api python tests/integration.py initial` before recreating the containers, then run the `persistence` phase with the JSON state returned by the first phase after `docker compose down` and `docker compose up -d --wait`. The test script is included in the image. See tests/integration.py. The experiment adapts stable ID, review fingerprint and suspect-link mechanisms from Doorstop and revision/hash/drift ideas examined in Vector Grace. Hashes demonstrate exact content matching; they do not prove source truth or semantic correctness.
Run `docker compose exec -T api python tests/integration.py conflicts` on an isolated test store to verify conflict detection, approval semantics and project isolation independently.
