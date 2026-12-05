# PR #34 review (Claude Opus reviewer) — CHANGES REQUESTED

1. [blocker] Caretaker "Assign to me" never renders: GET /me memberships lack membershipId (MaintenancePage.tsx:63,147-151; AuthContext.tsx:9-12; users.service.ts:43-48). Unit test mocks a field the API never sends.
2. [blocker] .age labels wrap ("1 h" -> "1/h", "5 Dec 2026" on 2 lines): components.css:1407-1418 sets white-space normal; design kit has nowrap. RequestCard buttons' data-allow-wrap hides it from the audit.
3. [should] Resolved/closed cards show createdAt in long format; should show resolvedAt/closedAt in short "5 Dec" (Asia/Dhaka); same for maintenance.autoClosesOn.
4. [should] i18n plurals: "3 open across 1 buildings", "1 days old", "1 hours old" (common.json:826,863-864; MaintenancePage.tsx:544).
5. [should] Reopen keeps assignee -> assigned caretaker stuck on an Open card (maintenance.service.ts:729-732).
6. [should] Auto-close timeline event attributed to the tenant (autoCloseRequests.ts:79 actorId = createdBy).
7. [should] Caretaker notification links go to /l/maintenance and bounce to /c (maintenance.service.ts:765,849; deliverOutbox.ts:955 drops ?request=).
8. [should] Board pagination: closed requests (oldest first) crowd open ones off page 1 (MaintenancePage.tsx:475-481, service order :533).
9. [should] No integration test for the new tenant maintenance_photo branch in files.service.ts:376-389.
10. [should] Tenant home open-requests card can say "No open requests" wrongly (limit 5 + client filter).
11. [nit] Tenants receive neighbours' maintenance:updated via building room (emit.ts:81-82; HomePage building room).
12. [nit] FOR UPDATE lock taken before the visibility check (maintenance.service.ts:269-288).
13. [nit] autoClose job_runs records ok even when some closes failed (autoCloseRequests.ts:125-136).
