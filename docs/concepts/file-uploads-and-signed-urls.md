# File uploads, Cloudinary & expiring signed URLs

> **Updated in task V13 (originally V9).** Covers file handling architecture, magic-byte MIME sniffing (`detectMime`), image sanitization with Sharp, local disk vs Cloudinary authenticated storage, expiring signed download URLs, caretaker RLS isolation for tenant documents, and immediate deletion + `retention` retry.

## What problem it solves

Tenants upload payment slips, bank transfer screenshots, National ID (NID) cards, and rental agreements. Caretakers upload photos of broken pipes and damaged electrical fixtures. Landlords generate official rent receipts and financial statements.

These files contain sensitive personal and financial data:

- National ID numbers, photos, and personal addresses
- Bank account details, transaction references, and payment amounts
- Rental agreements, dispute evidence, and property condition photos

If files were uploaded to a public cloud bucket (e.g. `https://res.cloudinary.com/.../receipt.pdf`), anyone who guesses or intercepts the URL could view private tenant documents without authenticating. Public URLs also cannot enforce tenancy or role boundaries: a caretaker could open a tenant's NID scan, or a tenant could view another tenant's payment slips.

**Solution:** Files in BasaManager are **never public**. Every file is stored in an authenticated, private storage tier. Generating a download link requires passing an API authentication, tenancy, and role/RLS check, which returns an **expiring signed URL** valid for only 5 minutes (300 seconds).

---

## How it works here

### 1. Storage Driver Abstraction (`StorageDriver`)

The application defines a unified interface in `apps/api/src/config/storage/index.ts` so services do not depend on a specific storage provider:

```typescript
export interface StorageDriver {
  save(params: {
    buffer: Buffer;
    thumbBuffer?: Buffer;
    mime: string;
    publicId: string;
    fileId?: string;
    resourceType: 'image' | 'raw';
  }): Promise<void>;
  getSignedUrl(params: {
    fileId: string;
    publicId: string;
    resourceType: 'image' | 'raw';
    format?: string;
    expiresInSeconds: number;
    variant?: 'thumb' | 'original';
  }): Promise<{ url: string; expiresAt: string }>;
  read(publicId: string): Promise<Buffer>;
  readById(fileId: string, variant?: 'thumb' | 'original'): Promise<{ buffer: Buffer; mime: string } | null>;
  delete(publicId: string, resourceType: 'image' | 'raw'): Promise<void>;
}
```

Two implementations exist:

1. **`LocalStorageDriver`** (dev & test):
   - Stores files on the local filesystem (configured via `STORAGE_LOCAL_DIR`, defaulting to `.data/uploads`), writing both `publicId` paths and `byId/<fileId>` + `.meta.json` lookup files with path-traversal checks.
   - Generates HMAC-SHA256 signed URLs (`/api/files/local/:id?exp=<ms>&sig=<hex>[&variant=thumb]`) verified via `crypto.timingSafeEqual`. `GET /api/files/local/:id` is only mounted when `APP_ENV` is `'dev'` or `'test'`.
   - Ensures CI and local development run hermetically without external cloud credentials.
2. **`CloudinaryStorageDriver`** (staging & production):
   - Uploads files with `type: 'authenticated'` (never `upload` or public delivery) under `basamanager/<appEnv>/org/<orgId>/<kind>/<fileId>` (plus `_thumb` for images).
   - Generates expiring signed download URLs via `cloudinary.utils.private_download_url(...)` with `expires_at` 300 seconds in the future.
   - Deletes both the main object and (for images) `_thumb` via `cloudinary.uploader.destroy(..., { type: 'authenticated', invalidate: true })`.

### 2. Magic-Byte Sniffing & Image Sanitization (Sharp)

`FilesService.uploadFile` (`apps/api/src/modules/files/files.service.ts`) never trusts filenames or HTTP headers alone:

1. **Size cap**: Multer `memoryStorage` and `FilesService` enforce a 5 MB limit (`413 PAYLOAD_TOO_LARGE`).
2. **Magic-byte sniffing (`detectMime`)**: Blocks `MZ` (`0x4d 0x5a`) executables immediately and inspects binary signatures with `file-type`, permitting only JPEG, PNG, WebP, and PDF (`415 UNSUPPORTED_MEDIA_TYPE` otherwise).
3. **Kind-specific MIME rules**: For `kind === 'document'`, `ALLOWED_DOCUMENT_MIMES` restricts uploads further to `application/pdf`, `image/jpeg`, and `image/png` (WebP is rejected). If the client sent a `declaredMime`, it must match the sniffed MIME (`image/jpg` normalizes to `image/jpeg`).
4. **EXIF stripping & resizing (`processImage`)**: Images run through `sharp`: auto-rotated (`.rotate()`), resized to fit within `2000×2000` px without enlargement, re-encoded (stripping all EXIF GPS/camera metadata), and paired with a `400×400` px thumbnail. PDFs are stored as `resource_type: 'raw'` without raster alteration.
   Since V16 the decoder is bounded: `sharp` runs with `limitInputPixels: 40_000_000` (`MAX_INPUT_PIXELS`) and `sequentialRead`, a header check refuses an oversize image before decoding (a small PNG can decode to hundreds of megapixels, a "decompression bomb"), `sharp.concurrency(1)` plus `withImageLock` allow one image job at a time per process, and every job times out after 20 seconds (`IMAGE_JOB_TIMEOUT_SECONDS`) so a stuck job cannot block all uploads.

### 3. File Metadata & Document Isolation (`files` and `documents` Tables)

Every upload writes a row to the `files` table (`apps/api/prisma/schema.prisma`) inside `db.$tx`:

| Column              | Type                 | Description                                                                                        |
| ------------------- | -------------------- | -------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`               | Primary key                                                                                        |
| `org_id`            | `uuid`               | Tenant isolation key (`org_isolation` RLS)                                                         |
| `provider`          | `file_provider`      | `'local'` or `'cloudinary'`                                                                        |
| `public_id`         | `text`               | Unique path `basamanager/<appEnv>/org/<orgId>/<kind>/<fileId>`                                     |
| `resource_type`     | `file_resource_type` | `'image'` or `'raw'`                                                                               |
| `format` / `mime`   | `text`               | Normalized extension and sniffed MIME (`pdf`, `jpg`, `png`, `webp`)                                |
| `size_bytes`        | `integer`            | Sanitized payload size in bytes                                                                    |
| `sha256`            | `text`               | SHA-256 hex digest of stored bytes                                                                 |
| `kind`              | `file_kind`          | `payment_proof`, `maintenance_photo`, `document`, `receipt_pdf`, `statement_pdf`, `settlement_pdf` |
| `uploaded_by`       | `uuid` (nullable)    | User ID of uploader                                                                                |
| `deleted_at`        | `timestamptz` (null) | Set when tombstoned for deletion                                                                   |
| `object_deleted_at` | `timestamptz` (null) | Set when the `retention` worker successfully deletes a tombstoned storage object                   |

For lease documents (`kind = 'document'`), Postgres adds two `RESTRICTIVE` RLS policies (`apps/api/prisma/migrations/20261108000200_rls/migration.sql`): `no_caretaker` on `documents` and `no_caretaker_documents` on `files`. Because `RESTRICTIVE` policies are AND-ed with `org_isolation`, caretakers see zero `document` rows in SQL and get `404 NOT_FOUND` in the API (and `403 FORBIDDEN` if trying to upload `kind = 'document'`).

### 4. Expiring Signed URLs & Deletion / Retention

When a user requests `GET /api/files/:id/url` (with optional `?variant=thumb` for images):

1. **Auth, RLS & Role Check**: `FilesService.getFileSignedUrl` queries `files` with `deletedAt: null` inside `db.$tx`, rejects caretakers for `document` (and non-assigned building files), and verifies tenants only access their own uploads or `payment_proof` / `receipt_pdf` / `document` rows linked to their leases.
2. **Short-Lived Signature**: `storage.getSignedUrl` returns `{ url, expiresAt }` valid for 300 seconds.
3. **Deletion & Tombstone Retry**: `DocumentsService.deleteDocument` (`apps/api/src/modules/documents/documents.service.ts`) deletes the `documents` row and sets `files.deleted_at` in one transaction, then calls `storage.delete()` outside the transaction. If storage succeeds, it deletes the `files` row; if storage fails, the tombstoned `files` row (`deleted_at` set, `object_deleted_at` null) is retried daily at `03:30` Asia/Dhaka by `runRetention` (`apps/worker/src/jobs/retention.ts`), which also purges lease documents 365 days after `lease.end_date`.

---

## Diagram

```mermaid
sequenceDiagram
  autonumber
  actor User as Landlord / Tenant Browser
  participant API as Express API (/api/files & /api/leases/:id/documents)
  participant Sharp as detectMime + Sharp
  participant Driver as StorageDriver (Local / Cloudinary)
  participant DB as PostgreSQL (files & documents, RLS)

  Note over User,API: Upload & Attach Phase
  User->>API: POST /api/files (multipart: file + kind)
  API->>Sharp: Check 5 MB cap, sniff magic bytes, block MZ, strip EXIF (images)
  Sharp-->>API: Sanitized buffer + thumbBuffer + mime
  API->>Driver: save({ buffer, thumbBuffer, publicId, resourceType })
  API->>DB: INSERT INTO files (org_id, public_id, kind, uploaded_by)
  API-->>User: 201 Created { data: { fileId, publicId, kind, sizeBytes, mime } }
  opt Lease document
    User->>API: POST /api/leases/:id/documents { kind, fileId }
    API->>DB: SELECT files FOR UPDATE -> verify owner & kind -> INSERT documents
    API-->>User: 201 Created { data: DocumentDto }
  end

  Note over User,API: Download / View Phase
  User->>API: GET /api/files/:id/url
  API->>DB: SELECT * FROM files WHERE id = :id AND deleted_at IS NULL (RLS)
  API->>API: Verify caller role & lease/building scope (caretaker -> 404 on document)
  API->>Driver: getSignedUrl({ fileId, publicId, resourceType, expiresInSeconds: 300 })
  Driver-->>API: { url, expiresAt }
  API-->>User: 200 OK { data: { url, expiresAt } }
  User->>Driver: GET <url> (Direct download within 5 min)
```

---

## Gotchas

- **Never pass unauthenticated Cloudinary URLs**: Always upload with `type: 'authenticated'` and generate links via `private_download_url`.
- **Signed URLs are short-lived bearer capabilities**: Once `GET /api/files/:id/url` issues a 300-second URL, the URL itself carries the HMAC signature (no session cookie check on `/api/files/local/:id` or Cloudinary CDN). Security relies on blocking unauthorized roles (e.g. caretakers) at `/api/files/:id/url`, keeping TTLs at 5 minutes, and deleting objects on `DELETE /api/documents/:id`.
- **WebP is allowed for proofs/photos, not documents**: `detectMime` accepts WebP, but `uploadFile` restricts `kind === 'document'` to PDF, JPEG, and PNG per story D1.
- **Multipart boundaries in `fetch`**: When sending `FormData` from the browser (`apps/web/src/lib/api/documents.ts`), never set `'Content-Type': 'multipart/form-data'` manually; let the browser supply the boundary.
- **Compensating deletes**: If `tx.file.create` fails after `storage.save`, `uploadFile` calls `storage.delete` to avoid orphan blobs. Conversely, `deleteDocument` calls `storage.delete` _after_ the DB transaction commits so a failed storage call never rolls back the user's deletion, leaving a tombstone for `retentionJob`.

---

## Where in code

- Storage interface & drivers: `apps/api/src/config/storage/index.ts` (`StorageDriver`, `LocalStorageDriver`, `CloudinaryStorageDriver`, `createLocalSignature`, `verifyLocalSignature`)
- File upload & signed URLs: `apps/api/src/modules/files/` (`files.routes.ts`, `files.controller.ts`, `files.service.ts`)
- Lease documents module: `apps/api/src/modules/documents/` (`documents.routes.ts`, `documents.controller.ts`, `documents.service.ts`)
- RLS policies (`no_caretaker`, `no_caretaker_documents`): `apps/api/prisma/migrations/20261108000200_rls/migration.sql`
- Retention & tombstone retry worker: `apps/worker/src/jobs/retention.ts` (`runRetention`)
- Frontend document hooks & UI: `apps/web/src/lib/api/documents.ts`, `apps/web/src/components/domain/DocumentList.tsx`
- Database schema: `apps/api/prisma/schema.prisma` (`model File`, `model Document`)

---

## Self-check

1. Why are payment proof photos, receipts, and tenant documents never stored with public URLs?
   <details><summary>Answer</summary>They contain private financial and identity details (NID scans, rental agreements, bank transaction references, tenant names). Public URLs would let anyone with the link bypass authentication, role checks, and row-level security.</details>

2. How does BasaManager prevent uploading an executable disguised as a PDF or leaking GPS coordinates from phone photos?
   <details><summary>Answer</summary><code>detectMime</code> inspects raw magic bytes (explicitly rejecting <code>MZ</code> executables and unrecognised headers with <code>415</code>) and <code>processImage</code> runs images through <code>sharp</code>, re-encoding pixels and stripping all EXIF metadata.</details>

3. How long is an expiring signed download URL valid for?
   <details><summary>Answer</summary>300 seconds (5 minutes). Expired local URLs return <code>403 Signed URL expired</code>.</details>

4. Which storage driver is used in local development and automated CI tests, and how does it verify URLs?
   <details><summary>Answer</summary><code>LocalStorageDriver</code> writes to <code>.data/uploads</code> (or <code>STORAGE_LOCAL_DIR</code>) and issues <code>/api/files/local/:id?exp=...&amp;sig=...</code> URLs signed with HMAC-SHA256 using <code>STORAGE_URL_SECRET</code> (or <code>JWT_SECRET</code>). This keeps CI hermetic without Cloudinary credentials.</details>

5. What happens if <code>storage.delete()</code> fails while deleting a tenant document?
   <details><summary>Answer</summary>The <code>documents</code> row is already deleted and <code>files.deleted_at</code> is set, so API access immediately returns <code>404</code>. The tombstoned <code>files</code> row (with <code>object_deleted_at = null</code>) is picked up by the daily <code>retention</code> worker job, which retries <code>storage.delete()</code> and sets <code>object_deleted_at</code> on success.</details>
