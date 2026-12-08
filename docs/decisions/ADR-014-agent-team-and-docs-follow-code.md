# ADR-014: An agent team builds and documents everything; docs always follow the code

- **Status:** accepted (planning 2026-11-07; lead changed 2026-12-04)
- **Deciders:** Rony (owner) with the planning agent

## Context

The owner plans and reviews but does not write code, and must be able to explain every feature afterwards.

## Options considered

| Option                                                                                            | For                                                               | Against                                       |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------- |
| The owner writes the code                                                                         | Full understanding                                                | Not the project's goal                        |
| Agents write code, docs come later                                                                | Faster at first                                                   | Docs describe what was meant, not what exists |
| **Agents build, test, review and document in the same task; the docs are a deliverable** (chosen) | Docs match the merged code; every PR is reviewed by a fresh agent | Needs real checks that docs are right         |

## Decision

Claude Code leads and orchestrates one session per goal. Scoped build slices go to Gemini Hydrogen through `agy`, and fresh Claude subagents write critical tests first, review every PR, hunt bugs and do hard debugging and DevOps. Learning docs (level 0/1/2 diagrams, code walk, data map, edge cases, self-check) are written in the same task as the code, and `pnpm docs:check` plus `/sync-docs` guard against drift.

## Consequences

- `pnpm docs:check` proves pages, headings, diagrams, paths and links exist, not that every sentence is true, so the V17 pass compared the pages with the code.
- Quota limits sometimes stopped agents; the PROGRESS log records the hand-offs.

## Where to see it

[Learning path](/learning-path), `.agent/11-AGENT-TEAM.md`, `.agent/PROGRESS.md`, `scripts/docs-check.mjs`.
