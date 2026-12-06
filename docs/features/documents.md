# Documents

> Private lease document storage (NID front/back, rental agreements, other) with magic-byte MIME sniffing, EXIF removal, 5-minute signed URLs, immediate storage deletion, 365-day post-lease retention, and double-enforced caretaker invisibility (service + Postgres RLS). Written in task V13 (stories D1 to D3) from the code and tests on this branch. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

Landlords and tenants attach identity scans and rental agreements to a lease without ever exposing sensitive files to public URLs or building caretakers:

1. **Two-step sniffed upload & attach (`D1`)**: The client uploads a file (`<= 5 MB`) via `POST /api/files` with `kind = 'document'`. `FilesService.uploadFile` inspects the file's magic bytes (`detectMime`), rejects `MZ` executables and non-PDF/JPEG/PNG payloads (including WebP, which is rejected for `document`) with `415 UNSUPPORTED_MEDIA_TYPE`, verifies `declaredMime` matches detected bytes, strips EXIF metadata and generates a 400 px thumbnail for images (`sharp`), saves the object privately (`type: 'authenticated'` in Cloudinary or `.data/uploads` locally), and writes the `files` row. A second call (`POST /api/leases/:id/documents`) locks the `files` row `FOR UPDATE`, verifies `kind === 'document'` and `uploadedBy === ctx.userId`, prevents duplicate attachment (`409 CONFLICT`), and creates the `documents` row.
2. **Private viewing via 5-minute signed URLs (`D2`)**: `GET /api/files/:id/url` checks org membership, role, and lease ownership, then returns an expiring signed URL (`expiresInSeconds: 300`, either Cloudinary `private_download_url` or local HMAC-SHA256 `/api/files/local/:id?exp=...&sig=...`).
3. **Caretaker & admin invisibility (enforced twice)**: Caretakers have no Documents tab in `/l/leases/:id` (or `/c`), cannot upload `kind = 'document'` (`403 FORBIDDEN`), and receive `404 NOT_FOUND` on `GET/POST /api/leases/:id/documents`, `GET /api/files/:id/url`, and `DELETE /api/documents/:id` in both the service layer and Postgres `RESTRICTIVE` RLS policies (`no_caretaker` on `documents`, `no_caretaker_documents` on `files`). Platform admins have no org membership and are rejected at `createRequireMembership` (`404 NOT_FOUND`).
4. **Landlord-only deletion & 365-day retention (`D3`)**: Only landlords can delete documents (`DELETE /api/documents/:id`; lease tenants get `403 FORBIDDEN`, other tenants/caretakers get `404`). Deletion removes the `documents` row, tombstones `files.deleted_at`, calls `storage.delete()`, and hard-deletes the `files` row—or preserves the tombstone for `runRetention` retry if storage fails. Daily at `03:30` Asia/Dhaka, `runRetention` purges documents whose lease ended `> 365` days earlier and retries any tombstoned `files` rows.

Stories from `.agent/01-PRODUCT.md`:

- **D1**: Landlord or tenant uploads NID (front/back), rental agreement, or other lease document (PDF/JPG/PNG, `<= 5 MB`, checked by content magic bytes).
- **D2**: Landlord or that lease's tenant views or downloads documents via short-lived signed URLs; caretakers and platform admins cannot.
- **D3**: Landlord deletes a document, removing both the database records and the stored object.

### UI snapshots

Captured by [capture-v13-screenshots.spec.ts](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/capture-v13-screenshots.spec.ts):

- **Landlord lease Documents tab** (`/l/leases/:id`):
  ![Landlord lease documents desktop light](/screenshots/documents/lease-documents-1440-light.png)
  - Mobile variants: [390px light](/screenshots/documents/lease-documents-390-light.png) · [390px dark](/screenshots/documents/lease-documents-390-dark.png) · [360px dark](/screenshots/documents/lease-documents-360-dark.png)
- **Tenant lease page with Documents** (`/t/lease`):
  ![Tenant lease documents desktop light](/screenshots/documents/tenant-lease-documents-1440-light.png)
  - Mobile variants: [390px light](/screenshots/documents/tenant-lease-documents-390-light.png) · [390px dark](/screenshots/documents/tenant-lease-documents-390-dark.png) · [360px dark](/screenshots/documents/tenant-lease-documents-360-dark.png)

## 2. Explain it in 2 minutes

> "Tenants upload National ID cards and rental agreements—some of the most sensitive data in the app—so we protect them with four layers.
>
> First, on upload, we never trust the filename or `Content-Type` header alone. `detectMime` reads the actual magic bytes of the buffer, blocks `MZ` executables immediately, restricts documents to PDF, JPEG, or PNG under 5 MB, checks that the declared MIME matches the real bytes, and runs images through `sharp` to strip EXIF GPS data before saving them as private (`type: 'authenticated'`) objects.
>
> Second, files are never public. When a landlord or that lease's tenant clicks View, the browser calls `GET /api/files/:id/url`, which checks permissions and hands back a signed URL that expires in 5 minutes.
>
> Third, caretakers must never see tenant IDs, even though they manage the building. We enforce that twice: `DocumentsService` and `FilesService` reject caretakers immediately, and Postgres enforces two `RESTRICTIVE` row-level security policies—`no_caretaker` on `documents` and `no_caretaker_documents` on `files`—so even a buggy SQL query run under `app.role = 'caretaker'` returns zero rows.
>
> Fourth, when a landlord deletes a document, we delete the `documents` row, mark `files.deleted_at` inside a transaction, and then call `storage.delete()` to remove the object from Cloudinary or disk. If Cloudinary hiccups after the DB commit, the `files` tombstone stays behind so our daily `03:30` Asia/Dhaka `retention` worker retries the object deletion—and the same job also purges documents 365 days after a lease ends."

## 3. Level 0 diagram

![Tenant Documents, level 0](../diagrams/documents/l0-documents.svg)

Data in: Uploaded binary files (`POST /api/files` with `kind = 'document'`), document metadata (`{ kind, fileId }`), signed-URL view requests, and landlord delete requests.
Data out: `DocumentDto` lists and 300-second expiring signed download URLs (`{ url, expiresAt }`).
Postgres stores `documents` and `files` protected by `org_isolation` plus `RESTRICTIVE` caretaker-blocking policies; object storage holds encrypted/private blobs in Cloudinary (`type: 'authenticated'`) or `.data/uploads` locally.

## 4. Level 1 diagram

![Tenant Documents, level 1: Double Lock (Service + Postgres RLS)](../diagrams/documents/l1-documents.svg)

Every document operation passes through two independent locks and a two-step attachment flow:

1. **Service Role Lock**: `DocumentsService` rejects `ctx.role === 'caretaker'` with `404 NOT_FOUND` before any query; `FilesService.uploadFile` rejects caretaker document uploads (`403 FORBIDDEN`) and `getFileSignedUrl` returns `404` for caretakers requesting `kind === 'document'`. Tenants only pass `assertLeaseAccessibleForDocuments` if their `membershipId` is in `lease_tenants` for that lease.
2. **Postgres RLS Lock**: `db.$tx(ctx, ...)` sets `app.org_id`, `app.user_id`, and `app.role`. `documents` and `files` both enforce `org_isolation` ANDed with `RESTRICTIVE` policies `no_caretaker` and `no_caretaker_documents`.
3. **Two-Step Attach**: `POST /api/files` uploads and sanitizes the file; `POST /api/leases/:id/documents` locks the `files` row `FOR UPDATE`, verifies `kind === 'document'` and `uploaded_by === ctx.userId`, prevents double attachment (`409`), and inserts `documents`.
4. **View or Delete**: View returns a 300-second signed URL; delete (landlord only) deletes `documents`, tombstones `files`, calls `storage.delete()`, and deletes `files`.

## 5. Level 2 diagram

![Document Lifecycle, level 2: Sniff -> Storage -> Signed URL -> Delete & Retention](../diagrams/documents/l2-document-lifecycle.svg)

Inside [`files.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts), [`documents.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.service.ts), and [`retention.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/retention.ts):

1. **Upload & Sniff**: Multer limits uploads to 5 MB in memory (`413`). `detectMime` rejects `MZ` executables (`0x4d 0x5a`) and unrecognised bytes (`415`), `ALLOWED_DOCUMENT_MIMES` blocks WebP (`415`), and `declaredMime` must match detected MIME (`415`). Images run through `sharp` (`rotate()`, max `2000×2000`, EXIF stripped, plus `400×400` thumbnail).
2. **Store & Attach**: `storage.save()` stores the object under `basamanager/<appEnv>/org/<orgId>/document/<fileId>`; if the `files` insert fails, a compensating `storage.delete()` cleans up. `attachDocument` locks `files` with `FOR UPDATE`, checks `kind === 'document'`, `uploaded_by === ctx.userId`, and uniqueness (`409` if already attached).
3. **Signed URL**: `getFileSignedUrl` authorizes landlord, lease tenant, or pre-attach uploader and returns a 300-second URL. Local mode signs `${fileId}:${expMs}` (or `:${variant}`) with HMAC-SHA256; Cloudinary mode calls `private_download_url(..., { type: 'authenticated', expires_at })`.
4. **Delete & Retention**: `deleteDocument` locks `documents` `FOR UPDATE`, deletes the `documents` row, sets `files.deleted_at = now` inside `$tx`, then calls `storage.delete()` outside `$tx`. On storage success it deletes the `files` row (a failure of that DB delete is logged separately and left for retention); on storage failure it logs a warning and leaves the tombstone (`deleted_at` set, `object_deleted_at` null). Daily at `03:30` Asia/Dhaka, `runRetention` purges documents whose lease (`ended` / `ended_with_dues` in active orgs) has `end_date < todayDhaka - 365 days`, and retries up to 100 tombstoned `files` rows of active orgs, oldest `deleted_at` first. On retry success a `kind = 'document'` row is hard-deleted (as on the main path); other kinds get `object_deleted_at = now`. For images, a failed `_thumb` delete in Cloudinary now fails the whole delete, so the tombstone stays and is retried.

## 6. Sequence diagrams

### 6.1 Upload, sniff, attach & 5-minute signed URL view

```mermaid
sequenceDiagram
  autonumber
  participant U as Landlord / Tenant Browser (DocumentList)
  participant F as FilesController -> FilesService
  participant S as StorageDriver (Local / Cloudinary)
  participant D as DocumentsController -> DocumentsService
  participant DB as PostgreSQL (files & documents, RLS)

  U->>F: POST /api/files (multipart: file, kind='document')
  F->>F: Multer <= 5 MB -> detectMime() (reject MZ / non-PDF/JPG/PNG)
  opt resourceType == 'image'
    F->>F: sharp: auto-rotate, max 2000px, strip EXIF, 400px thumb
  end
  F->>S: storage.save({ publicId, buffer, thumbBuffer, type: 'authenticated' })
  F->>DB: BEGIN $tx -> INSERT INTO files -> COMMIT
  F-->>U: 201 Created { data: { fileId, publicId, kind: 'document', mime, sizeBytes } }

  U->>D: POST /api/leases/:id/documents { kind: 'nid_front', fileId }
  D->>DB: BEGIN $tx -> assertLeaseAccessibleForDocuments()
  D->>DB: SELECT ... FROM files WHERE id = :fileId AND org_id = :orgId FOR UPDATE
  D->>D: Verify kind == 'document', uploaded_by == ctx.userId, not already attached (409)
  D->>DB: INSERT INTO documents -> COMMIT
  D-->>U: 201 Created { data: DocumentDto }

  Note over U,S: Viewing the document later
  U->>F: GET /api/files/:fileId/url
  F->>DB: BEGIN $tx -> SELECT files (RLS) -> verify landlord or lease tenant -> COMMIT
  F->>S: storage.getSignedUrl({ expiresInSeconds: 300 })
  S-->>F: { url, expiresAt }
  F-->>U: 200 OK { data: { url, expiresAt } }
  U->>S: GET <signedUrl> (valid 5 min)
  S-->>U: 200 OK (file bytes)
```

### 6.2 Caretaker blocked on copied API URL & RLS SQL level -> 404

```mermaid
sequenceDiagram
  autonumber
  participant C as Caretaker Browser / Session
  participant API as Express API (FilesController / DocumentsController)
  participant DB as PostgreSQL (bm_app, app.role = 'caretaker')

  Note over C,API: Caretaker copies /api/files/:fileId/url or /api/leases/:id/documents from Landlord
  C->>API: GET /api/files/:fileId/url (with caretaker cookie + X-Org-Id)
  API->>DB: BEGIN $tx -> set_config('app.role', 'caretaker', true)
  API->>DB: SELECT * FROM files WHERE id = :fileId AND org_id = :orgId AND deleted_at IS NULL
  Note over DB: RESTRICTIVE policy no_caretaker_documents hides kind = 'document'
  DB-->>API: null (0 rows)
  API->>API: If row ever reached service: if (file.kind === 'document') throw 404
  API-->>C: 404 NOT_FOUND ("File not found")

  C->>API: GET /api/leases/:id/documents
  API->>API: DocumentsService checks if (ctx.role === 'caretaker') throw 404
  API-->>C: 404 NOT_FOUND ("Lease not found")
```

### 6.3 Delete with storage failure -> tombstone preserved -> daily retention retry

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord Browser
  participant D as DocumentsService.deleteDocument
  participant DB as PostgreSQL (documents & files)
  participant S as StorageDriver (Cloudinary / Local)
  participant W as Worker (runRetention at 03:30 Dhaka)

  L->>D: DELETE /api/documents/:id
  D->>DB: BEGIN $tx -> SELECT document -> SELECT documents ... FOR UPDATE
  D->>DB: DELETE FROM documents WHERE id = :id
  D->>DB: UPDATE files SET deleted_at = now WHERE id = :fileId
  D->>DB: COMMIT

  D->>S: storage.delete(publicId, resourceType)
  alt Storage succeeds
    S-->>D: ok
    D->>DB: BEGIN $tx -> DELETE FROM files WHERE id = :fileId -> COMMIT
    D-->>L: 200 OK { data: { deleted: true } }
  else Storage throws (network / Cloudinary outage)
    S-->>D: Error (caught)
    Note over D,DB: Log warning; keep files tombstone (deleted_at set, object_deleted_at NULL)
    D-->>L: 200 OK { data: { deleted: true } } (GET /files/:id/url already 404s)
    Note over W,S: Next 03:30 Asia/Dhaka runRetention() Pass B
    W->>DB: SELECT files WHERE deleted_at IS NOT NULL AND object_deleted_at IS NULL LIMIT 100
    W->>S: storage.delete(publicId, resourceType)
    S-->>W: ok
    W->>DB: UPDATE files SET object_deleted_at = now WHERE id = :id AND object_deleted_at IS NULL
    W->>DB: INSERT INTO job_runs (job='retention', status='ok', details)
  end
```

## 7. Code walk

### Shared contracts & OpenAPI

- [`packages/shared/src/enums.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/enums.ts): Defines `documentKindSchema` (`nid_front`, `nid_back`, `agreement`, `other`) and `fileKindSchema` (`maintenance_photo`, `payment_proof`, `document`, `receipt_pdf`, `statement_pdf`, `settlement_pdf`).
- [`packages/shared/src/api/documents.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/documents.ts): Defines `documentDtoSchema`, `createDocumentRequestSchema`, `documentResponseSchema`, `documentsListResponseSchema`, and `deleteDocumentResponseSchema`.
- [`packages/shared/src/api/files.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/files.ts): Defines `uploadFileBodySchema`, `uploadFileResponseSchema`, `signedUrlQuerySchema`, `signedUrlResponseSchema`, and `serveLocalQuerySchema`.
- [`scripts/openapi.mjs`](https://github.com/RHRONY05/BasaManager/blob/main/scripts/openapi.mjs): Registers `/api/leases/{id}/documents` (`GET`, `POST`) and `/api/documents/{id}` (`DELETE`) in `docs/reference/openapi.json`.

### Express API & Storage

- [`apps/api/src/app.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): Mounts `createFilesRoutes` at `/api/files`, and mounts `createDocumentsRoutes` across `/api/leases` (`/:id/documents`) and `/api/documents` (`/:id`).
- [`apps/api/src/middleware/org.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/middleware/org.ts): `createRequireMembership` rejects callers without an active membership in `X-Org-Id` (including platform admins) with `404 NOT_FOUND`.
- [`apps/api/src/modules/files/files.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.routes.ts) & [`files.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.controller.ts): Configures Multer `memoryStorage` (`5 * 1024 * 1024` limit -> `413 PAYLOAD_TOO_LARGE`), gates `POST /` and `GET /:id/url` with `generalLimiter`, `requireUser`, and `requireMembership`, and mounts `GET /local/:id` only when `APP_ENV` is `'dev'` or `'test'`.
- [`apps/api/src/modules/files/files.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts):
  - `detectMime`: Rejects `0x4d 0x5a` (`MZ` executables) and uses `fileTypeFromBuffer` to allow only JPEG, PNG, WebP, and PDF (`415 UNSUPPORTED_MEDIA_TYPE` otherwise).
  - `processImage`: Re-encodes images with `sharp` (`.rotate()`, max `2000×2000`, strips EXIF) and builds a `400×400` thumbnail.
  - `uploadFile`: Rejects `caretaker` for `kind === 'document'` (`403`), enforces `ALLOWED_DOCUMENT_MIMES` (`application/pdf`, `image/jpeg`, `image/png`), compares `declaredMime` against detected MIME, saves object to `storage`, writes `files` inside `$tx` (compensating `storage.delete` on DB error).
  - `getFileSignedUrl`: Checks `deletedAt: null`, rejects `caretaker` for `kind === 'document'` (`404`), verifies `tenant` uploaded the file or holds a lease containing the `document` row (`404` otherwise), and returns a 300-second signed URL.
  - `serveLocalFile`: Validates expiration against `clock.now()` and timing-safe HMAC signature (`verifyLocalSignature`), returning `403` on expired/invalid signatures and `404` if the object is missing on disk.
- [`apps/api/src/config/storage/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/storage/index.ts): `LocalStorageDriver` (`.data/uploads` + `byId/<uuid>` + `.meta.json`, path traversal guards, HMAC URLs, `unlinkIgnoreMissing` on `delete`) and `CloudinaryStorageDriver` (`type: 'authenticated'`, `private_download_url`, `uploader.destroy(..., { type: 'authenticated', invalidate: true })`).
- [`apps/api/src/modules/documents/documents.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.routes.ts) & [`documents.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.controller.ts): Wires `GET /:id/documents`, `POST /:id/documents`, and `DELETE /api/documents/:id` behind `generalLimiter`, `requireUser`, and `requireMembership`.
- [`apps/api/src/modules/documents/documents.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.service.ts):
  - `assertLeaseAccessibleForDocuments`: Landlord sees any org lease; tenant sees only leases where `tenants: { some: { membershipId } }`; everyone else gets `404`.
  - `listLeaseDocuments`: Rejects `caretaker` immediately (`404`), filters `file: { deletedAt: null }`, orders `createdAt desc, id desc`.
  - `attachDocument`: Locks `files` row `FOR UPDATE`, rejects wrong kind (`400`), foreign uploader (`404`), or already-attached file (`409`), and inserts `Document`.
  - `deleteDocument`: Rejects `caretaker` (`404`), returns `403` for own-lease tenant and `404` for other tenant, locks `documents` `FOR UPDATE`, deletes `documents` row + sets `files.deletedAt`, then calls `storage.delete()` outside `$tx` and deletes `files` row (or logs warning keeping tombstone).

### Database RLS & Background Retention

- [`apps/api/prisma/migrations/20261108000200_rls/migration.sql`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000200_rls/migration.sql): Enables & forces RLS on `documents` and `files` (`org_isolation`) and adds `RESTRICTIVE` policies `no_caretaker` (on `documents`) and `no_caretaker_documents` (on `files` when `kind = 'document'`).
- [`apps/worker/src/jobs/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/index.ts) & [`apps/worker/src/jobs/retention.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/retention.ts): Registers `retentionJob` (`30 3 * * *` Asia/Dhaka, 120s Redis lock). `runRetention` deletes documents whose lease (`ended`/`ended_with_dues` in active orgs) ended `> 365` days before `todayDhaka`, then retries up to 100 tombstoned `files` rows (`deletedAt != null && objectDeletedAt == null`) and logs stats to `job_runs`.

### Frontend PWA

- [`apps/web/src/lib/api/keys.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/keys.ts) & [`apps/web/src/lib/api/documents.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/documents.ts): `keys.leaseDocuments(leaseId)`, `useLeaseDocuments`, `uploadDocumentFile` (`POST /api/files` with `FormData`), `getDocumentSignedUrl`, `useAttachDocument`, and `useDeleteDocument`.
- [`apps/web/src/components/domain/DocumentList.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/DocumentList.tsx): Renders privacy banner, document rows (icon, kind label, MIME/size/date/uploader), Upload modal (client-side 5 MB & MIME pre-check before `POST /api/files` + attach), View/Download button (requests fresh signed URL on click; opens inline image modal or new tab for PDF), and landlord-only Delete confirm modal.
- [`apps/web/src/pages/landlord/LeaseDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/LeaseDetailPage.tsx) & [`apps/web/src/pages/tenant/TenantLeasePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/TenantLeasePage.tsx): Landlord `/l/leases/:id` renders the **Documents** tab (`role !== 'caretaker'`, `canUpload`, `canDelete={role === 'landlord'}`); tenant `/t/lease` renders `<DocumentList leaseId={lease.id} canUpload canDelete={false} isTenantView />`.

## 8. Where the data lives

| Data Item              | Store    | Columns / Keys                                                                                                                                                         | Access / Permissions                                                                                                       | Retention                                                                                                              |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Document Metadata      | Postgres | `documents` (`id`, `org_id`, `lease_id`, `kind`, `file_id`, `uploaded_by`, `created_at`)                                                                               | RLS `org_isolation` + `RESTRICTIVE no_caretaker`; service allows L & lease T only                                          | Deleted immediately by L (`D3`), or 365 days after lease end (`retentionJob`)                                          |
| File Object Record     | Postgres | `files` (`id`, `org_id`, `provider`, `public_id`, `resource_type`, `format`, `mime`, `size_bytes`, `sha256`, `kind`, `uploaded_by`, `deleted_at`, `object_deleted_at`) | RLS `org_isolation` + `RESTRICTIVE no_caretaker_documents` (`kind = 'document'`); `deleted_at != null` hidden from queries | Hard-deleted on immediate storage delete, or tombstoned (`deleted_at` set) until `retention` marks `object_deleted_at` |
| Private Binary & Thumb | Storage  | `basamanager/<appEnv>/org/<orgId>/document/<fileId>` (plus `_thumb` for images; local also writes `byId/<fileId>`)                                                     | Cloudinary `type: 'authenticated'` or local `.data/uploads`; read only via 300s signed URL                                 | Deleted immediately on `DELETE /api/documents/:id` or retried by `retentionJob`                                        |
| Retention Job Log      | Postgres | `job_runs` (`job = 'retention'`, `status`, `finished_at`, `details`)                                                                                                   | No RLS; written by worker, surfaced in `admin_health` view                                                                 | Retention job (V15)                                                                                                    |
| Retention Job Lock     | Redis    | `lock:job:retention` (120s TTL)                                                                                                                                        | Worker instances only (`withJobLock`)                                                                                      | Ephemeral (TTL)                                                                                                        |

## 9. Data lifecycle

1. **Upload & Attach**: `POST /api/files` writes the private object and `files` row; `POST /api/leases/:id/documents` links it to the lease in `documents`. If an uploaded `fileId` is never attached, `getFileSignedUrl` only lets its uploader view it, and since V15 (issue #37) the retention job deletes it, row and stored object, once it is 24 hours old (it takes the same row lock as the attach, so an attach in progress always wins).
2. **View**: `GET /api/files/:id/url` generates a 300-second signed URL dynamically—no signed URL is ever stored in Postgres or logs.
3. **Immediate Delete (Landlord)**: `DELETE /api/documents/:id` deletes `documents`, sets `files.deleted_at`, calls `storage.delete()`, and deletes the `files` row. Once `files.deleted_at` is set, `GET /api/files/:id/url` immediately returns `404` and (in local mode) `/api/files/local/:id` returns `404` as soon as the disk file is removed.
4. **Storage Failure Recovery**: If `storage.delete()` fails after the first transaction commits, the `files` row stays tombstoned (`deleted_at` set, `object_deleted_at` null). `runRetention` retries up to 100 tombstoned rows daily at `03:30` Asia/Dhaka and sets `object_deleted_at` once `storage.delete()` succeeds.
5. **Lease End & 365-Day Retention**: When a lease ends (`ended` or `ended_with_dues`), its documents remain accessible to the landlord and the lease's tenant for 365 calendar days (Asia/Dhaka). Once `end_date < todayDhaka - 365 days` (and the org is `active`), `runRetention` deletes the `documents` row, tombstones `files`, removes the storage object, and deletes `files`. Suspended orgs are skipped by `runRetention`. **Account deletion (V15):** when a user deletes their account, their own uploads and the NID front/back documents of a lease where no other tenant with a live (not deleted) account remains are deleted at once (rows, tombstones, then stored objects); NID documents of a lease with a co-tenant and the landlord's agreement stay. See [Data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md).

## 10. Edge cases & failure modes

| Case                                                                | What happens                                                                                                                                                                                                                                                               | Where it's handled                                              | Test proving it                                                                     |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| One account uploads in a loop to fill storage                       | `POST /files` allows 30 uploads per user per 10 minutes (Redis-backed `uploadLimiter`, counted even when the upload is rejected); the 31st gets `429 RATE_LIMITED`. Other users are not affected. Never-attached files are cleaned up by the V15 retention job (issue #37) | `uploadLimiter` in `middleware/rateLimit.ts`, `files.routes.ts` | `apps/api/test/files/upload-limit.int.test.ts`                                      |
| Caretaker accesses documents via API or SQL                         | Service returns `404 NOT_FOUND` (`403` on upload); `bm_app` SQL with `app.role = 'caretaker'` returns `0` rows from `documents` and `files` (`kind='document'`)                                                                                                            | `documents.service.ts`, `files.service.ts`, `no_caretaker` RLS  | `apps/api/test/documents/documents.int.test.ts`, `tests/e2e/documents.spec.ts`      |
| Tenant tries to delete own or another tenant's document             | Own lease document returns `403 FORBIDDEN`; another lease's document returns `404 NOT_FOUND`; UI hides Delete button                                                                                                                                                       | `documents.service.ts` (`deleteDocument`), `DocumentList.tsx`   | `documents.int.test.ts`, `documents.service.test.ts`, `DocumentList.test.tsx`       |
| Executable (`MZ`) or text renamed to `.pdf`, or WebP for `document` | Magic-byte sniffing (`detectMime` + `ALLOWED_DOCUMENT_MIMES`) rejects with `415 UNSUPPORTED_MEDIA_TYPE` and writes 0 `files` rows                                                                                                                                          | `files.service.ts` (`detectMime`, `uploadFile`)                 | `documents.int.test.ts` ("415 for an executable"), `files.service.test.ts`          |
| File larger than 5 MB                                               | Multer and `FilesService.uploadFile` reject with `413 PAYLOAD_TOO_LARGE` without saving bytes or DB rows                                                                                                                                                                   | `files.controller.ts`, `files.service.ts`                       | `documents.int.test.ts` ("413 above 5 MB"), `files.service.test.ts`                 |
| Concurrent attach of same `fileId` (or re-attach)                   | `SELECT ... FROM files ... FOR UPDATE` serializes callers; winner gets `201`, loser gets `409 CONFLICT`                                                                                                                                                                    | `documents.service.ts` (`attachDocument`)                       | `documents.int.test.ts` ("concurrent attach of the same file: exactly one wins")    |
| Attaching wrong kind, another user's file, or another org's file    | Wrong `kind` (`payment_proof`) returns `400 VALIDATION_FAILED`; foreign uploader or foreign org returns `404 NOT_FOUND`                                                                                                                                                    | `documents.service.ts` (`attachDocument`)                       | `documents.int.test.ts` ("fileId rules"), `documents.service.test.ts`               |
| Signed URL expired (> 5 minutes) or used after delete               | Expired local signature returns `403 Forbidden`; deleted object returns `404` on both `/api/files/:id/url` and `/api/files/local/:id`                                                                                                                                      | `files.service.ts` (`serveLocalFile`, `getFileSignedUrl`)       | `documents.int.test.ts` ("url expires after 5 minutes", "old signed url then 404s") |
| Storage delete fails during `DELETE /documents/:id` or `retention`  | DB `documents` row is gone and `files.deleted_at` is set; `storage.delete` failure is logged and `runRetention` retries up to 100 tombstones daily                                                                                                                         | `documents.service.ts`, `apps/worker/src/jobs/retention.ts`     | `documents.service.test.ts`, `apps/worker/src/jobs/retention.test.ts`               |

## 11. Security

1. **Double-locked caretaker invisibility**: `DocumentsService` and `FilesService` explicitly deny `role === 'caretaker'`, backed by Postgres `RESTRICTIVE` RLS policies (`no_caretaker` on `documents` and `no_caretaker_documents` on `files`) verified by [`rls.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/rls.int.test.ts) and [`documents.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/documents/documents.int.test.ts).
2. **Private storage & expiring signed URLs**: Objects upload with `type: 'authenticated'` in Cloudinary (never public `upload`), and `getFileSignedUrl` issues 300-second URLs after checking role and lease scope. Note that a signed URL itself is a short-lived bearer capability (5 min) once issued; caretakers and outsiders are blocked from obtaining one (`404`).
3. **Magic-byte sniffing & EXIF removal**: `detectMime` blocks `MZ` executables and checks binary signatures rather than file extensions, and `sharp` re-encodes images while stripping EXIF GPS/device metadata.
4. **Uploader ownership on attach**: `attachDocument` requires `file.uploaded_by === ctx.userId` so neither a tenant nor a landlord can guess a UUID and attach someone else's unattached `fileId`.
5. **Path traversal & timing-safe HMAC verification**: `LocalStorageDriver` rejects `..`, absolute paths, and non-whitelisted characters in `publicId`, verifies `path.resolve` containment, and checks signatures with `crypto.timingSafeEqual`.

## 12. Concepts used

- [File uploads, Cloudinary & expiring signed URLs](../concepts/file-uploads-and-signed-urls.md): Magic-byte sniffing, Sharp sanitization, `StorageDriver`, and 5-minute signed URLs.
- [Multi-tenancy & Postgres row-level security](../concepts/multi-tenancy-and-rls.md) (**new detail: `RESTRICTIVE` policies `no_caretaker` and `no_caretaker_documents`**).
- [Authorization](../concepts/authorization.md): Role isolation, `404` non-leakage, and lease membership scoping.
- [Transactions & locking](../concepts/transactions-and-locking.md): `SELECT ... FOR UPDATE` on `files` (attach) and `documents` (delete/retention).
- [Background jobs & cron](../concepts/background-jobs.md): Daily `03:30` Asia/Dhaka `retentionJob` with `withJobLock` and `job_runs` audit logging.

## 13. Tests

- **API unit tests**:
  - [`apps/api/src/modules/documents/documents.service.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.service.test.ts) (caretaker 404, tenant/landlord listing, `fileId` kind/owner/conflict checks, tenant 403/404 on delete, storage delete success vs tombstone fallback).
  - [`apps/api/src/modules/files/files.service.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.test.ts) (`detectMime`, `MZ` executable rejection, EXIF strip + 400px thumb, WebP blocked for `document`, caretaker upload 403 & URL 404, lease document URL access, local expiry check).
  - [`apps/api/src/modules/files/files.controller.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.controller.test.ts) (controller validation, 201 upload, `getUrl`, and `serveLocal` header/body handling; `/api/files` route integration and `/local/:id` signed serving are verified in [`apps/api/test/payments/payments.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/payments/payments.int.test.ts)).
- **Worker unit tests**: [`apps/worker/src/jobs/retention.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/retention.test.ts) (365-day Dhaka calendar cutoff, expired lease document deletion, tombstoned `files` retry + `objectDeletedAt`, storage failure idempotency, `job_runs` log).
- **Web unit tests**: [`apps/web/src/components/domain/DocumentList.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/DocumentList.test.tsx) (skeleton/error/retry/empty states, signed URL preview, two-step upload + attach, landlord delete confirm, tenant delete button hidden).
- **API integration tests**:
  - [`apps/api/test/documents/documents.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/documents/documents.int.test.ts) (20+ cases: landlord/tenant list/attach, caretaker/other-tenant/admin refusal, `fileId` rules + concurrent attach `[201, 409]`, MIME sniffing & 5 MB cap, 5-min signed URL expiry, direct `bm_app` SQL RLS check with `app.role = 'caretaker'`, delete removing DB rows + storage object + invalidating signed URL).
  - [`apps/api/test/rls.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/rls.int.test.ts) (verifies `RESTRICTIVE` `no_caretaker` and `no_caretaker_documents` policies exist in `pg_policies`).
- **E2E tests**: [`tests/e2e/documents.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/documents.spec.ts) (landlord uploads NID on `/l/leases/:id` -> tenant views image on `/t/lease` with no Delete button -> caretaker has no Documents tab and gets `404` on `/api/files/:id/url` and `/api/leases/:id/documents` -> landlord deletes NID -> signed URL and `/url` endpoint return `404`).

```bash
pnpm --filter @bm/api test src/modules/documents/ src/modules/files/
pnpm --filter @bm/worker test src/jobs/retention.test.ts
pnpm --filter @bm/web test src/components/domain/DocumentList.test.tsx
pnpm test:int apps/api/test/documents/documents.int.test.ts apps/api/test/rls.int.test.ts
pnpm test:e2e tests/e2e/documents.spec.ts
```

## 14. Try it yourself

1. Start the dev stack (`pnpm dev`) and seed demo data (`pnpm db:seed`).
2. Sign in as `landlord@demo.test` (`http://localhost:5173/login`), open `/l/tenants`, select an active lease, and open the **Documents** tab. Upload a PNG or PDF as **NID — front** and click the eye/download icon to inspect the 5-minute signed URL in DevTools Network.
3. Sign in as `tenant1@demo.test` in an incognito window and visit `/t/lease`: verify you see the uploaded document and can view it, with no delete button.
4. Sign in as `caretaker@demo.test`: verify there is no Documents section in the UI, and verify via `psql` (`SET app.role = 'caretaker'`) that `SELECT id FROM documents;` returns `0` rows.
5. **Break it**: In [`apps/api/src/modules/documents/documents.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/documents/documents.service.ts), temporarily remove the `if (file.uploaded_by !== ctx.userId)` check in `attachDocument` and run `pnpm test:int apps/api/test/documents/documents.int.test.ts`. Observe that `"must have been uploaded by the caller"` fails because a tenant could otherwise attach a landlord's unattached `fileId`. Revert the change.

## 15. Self-check

<details>
<summary>1. Why does uploading a document take two API calls (<code>POST /api/files</code> then <code>POST /api/leases/:id/documents</code>)?</summary>
Separating binary upload (Multer, magic-byte sniffing, Sharp processing, object storage) from domain attachment keeps <code>/api/files</code> reusable across payment proofs, maintenance photos, and lease documents, and keeps slow file processing outside the relational lease-attachment transaction.
</details>

<details>
<summary>2. How does BasaManager guarantee a caretaker cannot see tenant documents even if a developer writes a buggy controller?</summary>
Two independent layers enforce it: <code>DocumentsService</code> and <code>FilesService</code> explicitly reject <code>role === 'caretaker'</code>, AND Postgres applies <code>RESTRICTIVE</code> RLS policies (<code>no_caretaker</code> on <code>documents</code> and <code>no_caretaker_documents</code> on <code>files</code>), which are AND-ed with <code>org_isolation</code> so any <code>bm_app</code> query with <code>app.role = 'caretaker'</code> sees zero document rows.
</details>

<details>
<summary>3. <strong>What happens if</strong> someone renames <code>virus.exe</code> to <code>nid.pdf</code> and sends <code>Content-Type: application/pdf</code>?</summary>
<code>detectMime</code> inspects the raw buffer bytes rather than the filename or header, detects the <code>MZ</code> (<code>0x4d 0x5a</code>) executable signature, and rejects the upload with <code>415 UNSUPPORTED_MEDIA_TYPE</code> before any bytes are written to storage or Postgres.
</details>

<details>
<summary>4. <strong>What happens if</strong> Cloudinary or local storage fails while a landlord is deleting a document?</summary>
Transaction 1 has already committed deleting the <code>documents</code> row and setting <code>files.deleted_at = now</code>, so the document immediately disappears from the UI and <code>GET /api/files/:id/url</code> returns <code>404</code>. <code>deleteDocument</code> catches the storage error, logs a warning, and leaves the tombstoned <code>files</code> row (<code>deleted_at</code> set, <code>object_deleted_at</code> null) so the daily <code>retention</code> worker retries <code>storage.delete()</code>.
</details>

<details>
<summary>5. Why do we lock the <code>files</code> row with <code>SELECT ... FOR UPDATE</code> during <code>attachDocument</code>?</summary>
If two requests try to attach the same <code>fileId</code> at the exact same instant (even to two different leases), the row lock serializes them so the first commits <code>201 Created</code> and the second sees the existing <code>documents</code> row and returns <code>409 CONFLICT</code> without deadlocking.
</details>

<details>
<summary>6. When does the 365-day retention job delete a lease's documents?</summary>
Daily at <code>03:30</code> Asia/Dhaka, <code>runRetention</code> checks active organisations for leases with status <code>ended</code> or <code>ended_with_dues</code> whose <code>end_date</code> is strictly earlier than <code>todayDhaka - 365 calendar days</code>, then deletes the <code>documents</code> row, tombstones <code>files</code>, deletes the storage object, and deletes the <code>files</code> row.
</details>
