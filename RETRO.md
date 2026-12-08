# BasaManager retrospective

Built 2026-11-07 to 2026-12-08 by an agent team (Antigravity and Claude agents, no human in the loop after planning).
Sources: `.agent/METRICS.md`, `.agent/PROGRESS.md` and `gh pr list --state merged --limit 100`. Where a number is
not in those files it is not given. Known gaps in the sources: METRICS has no rows for V16 or V17 and no Goal 5
totals row, it still holds a stale "pending" V11 row from 2026-12-04 beside the real one, and the Goal 2 bug-hunt count
was never written down.

**In numbers:** 33 merged PRs; 27 bug-hunt issues (#13-#18, #27-#31, #36-#45, #52-#57), all closed; by PR #60 the local
suites were unit 1172, integration 940, layout plus isolation e2e 2398.

## Per goal

| Goal | Scope                                                        | Built by                                                                                                       | Review rounds (Opus unless noted)                                                                       | Bug-hunt issues                                                  |
| ---- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1    | V0-V5: preflight, contracts, design, infra, schema/RLS, auth | Mixed: Claude subagents (architect, devops, designer, debugger, docs), `agy` for tooling, api, worker, web, V5 | V3: 3 (CHANGES x2, APPROVE); V4: 2 (1 blocker); V5: 2 (3 blockers); V2: 1 (designer review, 0 blockers) | 6 (#13-#18), fixed in PR #19                                     |
| 2    | V6-V7: org, buildings, units, leases, portal                 | `agy` Gemini 3.8 Flash High                                                                                    | V6: 2; V7: 2 (Sonnet reviews); bug-hunt fix PR #22: 3                                                   | Findings and race conditions fixed in PR #22; count not recorded |
| 3    | V8-V10: billing, manual payments, SSLCommerz                 | `agy` Gemini 3.8 Flash High                                                                                    | V8: 2; V9: 4 (3 CHANGES); V10: 5 (4 CHANGES); fix PR #32: 2                                             | 5 (#27-#31): #28, #30, #31 from V8; #27, #29 from V9             |
| 4    | V11-V13: notifications, maintenance, notices and documents   | Claude lead; `agy` Hydrogen builds; Claude debuggers late                                                      | V11: 2; V12: 4; V13: 2; bug-hunt fix: 3                                                                 | 10 (#36-#45), plus a V11 RLS bug found by CI                     |
| 5    | V14-V17: dashboards, move-out, hardening, docs               | Claude lead; Claude builders after Hydrogen ran out of quota                                                   | V14: 3; V15: 3; V16: whole-app security review (0 critical, 1 high, 3 medium, 5 low)                    | 6 (#52-#57), fixed in PR #60                                     |

## What was built, and what review caught

- **Goal 1.** Monorepo and CI, the full visual design (24 screens), the VM with Docker, Caddy, backups and Sentry (v0.1.0 to prod), the schema with RLS, and in-house auth. Review caught a rollback blocker in V3, an `onUpdate` cascade on composite foreign keys in V4, and three auth blockers in V5 (its review fixes included a Google sign-in pre-account takeover and refresh-rotation races). The V1 docs agent found body-parser errors answering 500 and unredacted logs.
- **Goal 2.** Organisations, staff, buildings, units, tenants, leases, deposit ledger. The hunt tightened lock ordering.
- **Goal 3.** The billing engine (proration, electricity, late fees), manual payments with a gapless receipt counter, SSLCommerz with IPN validation. V10 needed 4 change rounds; V9 needed 3. The hunt found billing and lock-order bugs that review had not (a new tenant billed the previous tenant's units; bill and payment code locking in opposite orders, issue #29).
- **Goal 4.** Outbox worker, email and Web Push, live bell, maintenance state machine, notices, documents. Review caught the V11 blocker where one recipient's push failure re-sent everyone's email. The hunt found realtime rooms leaking other users' ids (#36) and sockets with no Origin check (#42). CI exposed a V11 bug review and the optimistic UI had hidden: `POST /notifications/:id/read` returned 500 for org-tagged rows.
- **Goal 5.** Dashboards, statements, admin, move-out settlement, account deletion, retention, V16 security and ops hardening, isolation, PWA, a11y and visual specs, then V17 docs. V16's new specs found real product gaps (no PWA icons or manifest, no offline banner, a service-worker `Vary: Origin` bug). The Goal 5 hunt found notice-period leases never billed (#52) and payments landing after move-out (#53). PR #58 fixed a worker image that shipped without Chromium, after the PDF smoke step in CI had not existed.

## Bugs that escaped to the bug hunts

Bugs found by a hunt after the PR merged: 6 + 5 + 10 + 6 = 27 named issues, plus Goal 2's unrecorded count. The recurring kinds were money and time edges (#28, #30, #31, #52, #53, #56), concurrency (#16, #29), and realtime scope (#36, #40, #42). Each of those areas had already passed an Opus review, so review caught design flaws well and long-range interactions less well.

## CI and flake issues

- V4 left a long run of CI-wait entries in PROGRESS and needed four merges of main before it merged; V5 went red on e2e at least three times (signup hit a 429 rate limit in the layout stress `beforeAll`; the pseudo-locale padding overflowed at 320 px) and on CodeQL once.
- CodeQL `js/xss-through-dom` on the V12 photo preview needed 2 fixes.
- The `weekly` workflow was red on 2026-11-23 and 2026-11-30 (`pnpm audit` without `--prod`, a dompurify advisory through docs); fixed by an override in PR #47.
- A merge was refused because a `[skip ci]` records commit left a PR behind a strict branch rule; records now go in the PR branch.
- The full Playwright run took about 37 minutes on one runner, so e2e was split over 3 shards behind one required `e2e` check. V15 failed once on unit coverage under 80% and once on the e2e time limit.
- Visual baselines exist for Linux but stay out of default CI until one real runner confirms a zero diff.

## Usage-limit and quota pauses

- 2026-11-08: "three Opus runs at once used up the 5-hour window"; rule set: one task at a time, no parallel Opus runs. The V2 design reviewer hit the limit and posted nothing.
- V12: one Hydrogen quota wait of 5 hours. V14: Hydrogen quota ran out on the docs (reset in about 3 h 40 min). V15: out of quota, no `agy` calls.
- 2026-12-06: the owner paused the build 22:33 to 00:00 for the Claude quota. V16: the Claude usage limit stopped two agents once; both resumed.

## What worked and what did not

**Worked**

- **Test-designer first.** Failing tests written by a separate agent (88 for V12, 48 for V13, 79 for V14, and V15's move-out suite) gave builders an exact target. When V15's builder broke an earlier fix to pass a test, the lead rejected it and the tests were changed instead.
- **Opus reviews on every PR.** Billing, auth, payments and RLS PRs went through 2 to 5 rounds; V10's 5 rounds and V9's 4 are where most money-handling flaws died.
- **Claude as lead.** One session per goal kept decisions in one place; the lead recorded rulings (for example staff rooms in Goal 4) in briefs, which builders then followed.
- **Specs that test the product, not the code** (isolation, PWA, a11y) found more real gaps in V16 than review did.

**Did not work**

- **Gemini Hydrogen as builder.** Rounds took 2 to 7 hours each, stopped whenever a shell command was denied, could not read files outside its worktree, and hit quota in V14 and V15. From Goal 4's bug hunt and all of V15 and V16, Claude debuggers and builders did the work in minutes and Hydrogen was dropped.
- **Review alone for cross-cutting bugs.** See the escaped bugs above; the hunts were needed.
- **Missing records.** Metrics were skipped for V16 and V17; PROGRESS carried a long tail of "CI wait" entries instead of outcomes.
- **Slow CI feedback.** A 37-minute e2e job made every fix expensive until sharding.

**Next time:** write the METRICS row at merge, run the PDF and worker-image smoke in CI from the first PDF feature, and add money-edge and realtime-scope cases to the test designer's checklist before review.
