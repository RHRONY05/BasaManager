# V12 e2e round 2 (lead run: 6 failed, 2106 passed)

1. states.spec.ts:440 check 9 (desktop+mobile): after clicking the "New request" link under a slow API (all /api/** delayed), URL changes to /t/requests/new but `h1` still shows "Maintenance Requests" after 300 ms. The new route must render its shell (h1 "New request" + skeleton) immediately: no route loader / Suspense that awaits API data before the page renders; preload the lazy chunk; render the heading outside any data-dependent boundary. Fix the APP, not the test.
2. Revert your loosened locator at states.spec.ts:441: `main [data-skeleton], main .rounded-lg` passes on any rounded box. Use `main [data-skeleton]` OR a specific, scoped locator for the real cached-lease content (e.g. a data-testid you add on the form). Keep the check meaningful.
3. layout.spec.ts:840 "tenant new request focused flow" under en-XA (360/320 px, light+dark): rule label-not-centred on `button.tile` (category tiles), dx 4.7–10.4 px. Make the tile label truly centred when it wraps or is long: text-align:center on the label, label block width 100%, min-width:0, no asymmetric padding/icon offset; tokens only. Do not change the audit.

Scope: apps/web/** and tests/e2e/** only. Do not run commands. Do not commit. Reply with files changed.
