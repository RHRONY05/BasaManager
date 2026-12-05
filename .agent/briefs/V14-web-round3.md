# Brief V14-web-round3 (same conversation)
You cannot run any shell commands: only read and edit files. Do not commit.
IMPORTANT: your work is now committed and merged into the task branch. Edit files in **D:/Projects/bm-wt/V14** (not V14-web) from now on.
Lead results (typecheck / lint / unit). Fix every item; don't loosen any assertion, don't disable lint rules:

Typecheck (apps/web):
- `src/lib/api/admin.ts(17,8): Module "@bm/shared" has no exported member 'AdminOrgsResponse'` — use the names that `packages/shared/src/api/admin.ts` actually exports (read it; don't add to shared unless a type is truly missing, and then only a type alias in that file).
- `src/pages/landlord/MaintenancePage.test.tsx(345,7)` and `src/pages/tenant/RequestDetailPage.test.tsx(88,7)`: membership fixtures missing `orgStatus: 'active'`.
- `src/pages/shared/SuspendedPage.test.tsx` lines 24, 32, 68, 75, 83: membership fixtures missing `membershipId`.

Lint (errors):
- `src/pages/landlord/ReportsPage.tsx:62:7` and `:68:7` — react-hooks: "Calling setState synchronously within an effect can trigger cascading renders". Derive the state instead (from the query result / a key), or set it in the event handler that starts the generation.

Unit tests (1051/1053):
- `src/pages/shared/SuspendedPage.test.tsx:53` "renders suspended message with org name and Sign out button": `Unable to find an accessible element with the role "button" and name /sign out/i`. Make the page render a real, accessible Sign out button (06-UI line 36: sign-out and org switcher only) — check whether it's hidden behind a menu or missing.
- `src/pages/landlord/DashboardPage.test.tsx:188` "renders KPIs, 6-month chart with table toggle, and attention cards/lists when buildings exist": `Unable to find an element with the text: Gas leak near stove`. The urgent/old requests list isn't rendering the request title from the mock — check whether the page fetches requests the way the test mocks them (endpoint / query key) and fix the page or, if the test mocks the wrong endpoint, the test (explain which).
Reply with what you changed.
