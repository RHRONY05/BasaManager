# ADR-011: GitHub Actions: checks on every PR, staging on merge, production by tag, automatic rollback

- **Status:** accepted (planning, 2026-11-07; built in task V3, e2e sharded in V16)
- **Deciders:** Rony (owner) with the planning agent

## Context

Deploying by hand from memory skips steps. Production must only receive what already ran on staging.

## Options considered

| Option                                                                                                                       | For                                          | Against                                |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------- |
| Manual deploys                                                                                                               | No setup                                     | The step skipped is the one that hurts |
| Deploy every merge straight to production                                                                                    | Fast                                         | No place to catch deploy-only problems |
| **Merge to `main` deploys staging; a `v*` tag deploys production** after a gate that staging runs that exact commit (chosen) | Same script both times; smoke test; rollback | Slower than straight to production     |

## Decision

CI (lint, typecheck, unit, integration, sharded e2e, image build with migrations, docs build, audit, gitleaks, CodeQL) must pass before merge. Deploy builds images to GHCR tagged with the git SHA, uploads infra and the env file over SSH, runs migrations (expand then contract, so an older image still works), runs a smoke test and rolls back to the previous images if it fails. Branch protection requires CI plus reviewer approval.

## Consequences

- Migrations must stay backwards compatible, or the rollback promise breaks.
- The database is never rolled back; a pre-deploy dump is the undo for a bad migration.

## Where to see it

[CI/CD pipeline](/concepts/ci-cd), [Deploy](/operations/deploy), [Roll back](/operations/rollback), `.github/workflows/`.
