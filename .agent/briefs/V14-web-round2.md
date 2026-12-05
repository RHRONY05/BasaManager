# Brief V14-web-round2 (same conversation)
You cannot run any shell commands: only read and edit files inside D:/Projects/bm-wt/V14-web. Do not commit.
Your three gaps are resolved on this branch (commit 3aec62a):
1. `isPlatformAdmin: boolean` is now on `/api/me` and on the `/auth/login` (and reset-password) response (`userProfileSchema` in packages/shared/src/api/auth.ts). Use it: a platform admin's home is `/a`; `RequireRole roles={['admin']}` must accept a user with `isPlatformAdmin` even with no memberships.
2. `GET /api/files/:id/url` returns `202 {data:{status:'rendering'}}` for a statement PDF that isn't rendered yet, `200` signed URL when ready (shared: `signedUrlRenderingEnvelopeSchema` in packages/shared/src/api/files.ts). Poll on that.
3. Seed figures: the seed is being fixed separately; **do not depend on it**. In `tests/e2e/dashboards.spec.ts` create the data the spec needs itself through the existing e2e helpers in `tests/helpers/**` (read how billing.spec.ts / pay-claim.spec.ts create landlords, leases, bills and payments) and assert totals you compute by hand in a comment. Same for admin.spec.ts (an admin user: check how tests/helpers creates or logs in a platform admin; if no helper exists, add one in tests/helpers that inserts via the owner DB URL the way other helpers do).
Now build everything in `.agent/briefs/V14-web.md` (scope, behaviour, lead notes).
