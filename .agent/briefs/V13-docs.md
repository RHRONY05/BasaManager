# Brief V13-docs (for: agy gemini-4-hydrogen-high)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/10-LEARNING.md` (feature page template, all 15 sections), `.agent/08-TASKS.md` task V13 docs line, `.claude/skills/visual-diagram/SKILL.md`. Mirror `docs/features/maintenance.md` (V12) and `docs/diagrams/maintenance/*.svg`.

## Goal
`docs/features/notices.md` and `docs/features/documents.md` explain exactly what the code on this branch does: who can see what, signed URLs, deletion from storage, retention (365 days after lease end), caretaker invisibility enforced twice (service + RLS `no_caretaker` / `no_caretaker_documents`).

## Scope
`docs/features/notices.md`, `docs/features/documents.md`, `docs/diagrams/notices/*.svg`, `docs/diagrams/documents/*.svg` (L0, L1, L2: notices L2 = post → outbox → worker fan-out → socket/push/email; documents L2 = upload sniff → storage → signed URL → delete + retention), `docs/overview/data-map.md`, `docs/concepts/file-uploads-and-signed-urls.md` (or the existing file-uploads concept page: update for documents), `docs/learning-path.md`. Sequence diagrams in Mermaid (upload + view; caretaker copied URL → 404; delete with storage failure → retry). Code walk, edge cases with the proving tests (from `apps/api/test/notices`, `apps/api/test/documents`, `tests/e2e/notices.spec.ts`, `documents.spec.ts`), self-check in `<details>`. Never describe code that does not exist.
**Do not touch:** code, tests, `.agent/**`.

## Must pass
`pnpm docs:check` and Prettier (the lead runs them).

## When done, reply with
Files changed, and any place where code and 01/04/06/03 disagree. Do not commit.
