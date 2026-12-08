# ADR-008: Files in Cloudinary as authenticated assets, served by short-lived signed URLs

- **Status:** accepted (planning 2026-11-07, Cloudinary chosen 2026-11-07; built in task V9)
- **Deciders:** Rony (owner) with the planning agent

## Context

Tenants upload proofs, landlords upload documents and photos. These are private. The owner did not want to share another project's storage (the Supabase free plan already had two active projects).

## Options considered

| Option                                                                                                             | For                     | Against                                                         |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------- | --------------------------------------------------------------- |
| Files in Postgres or on the VM disk                                                                                | No third party          | Backups and VM disk grow; no image tooling                      |
| Public URLs on a bucket                                                                                            | Easy                    | Anyone with a link sees a tenant's ID document                  |
| **Cloudinary, uploaded as `type: authenticated`**, expiring signed download URLs after a permission check (chosen) | Never public; free plan | Third-party dependency; dev and test use a local driver instead |

## Decision

A small `storage` interface has two drivers: `local` (disk plus HMAC-signed expiring URLs, used in dev and test) and Cloudinary. Files live under `basamanager/<env>/org/<orgId>/...`. Images are re-encoded with `sharp` (EXIF removed, at most 2000 px, plus a 400 px thumbnail), PDFs are stored raw. A download is allowed only after a permission check and returns a URL valid for 5 minutes.

## Consequences

- Tests never call Cloudinary.
- V16 added decoder limits (pixel cap, one job at a time, 20 s timeout) against oversized images.

## Where to see it

[File uploads & signed URLs](/concepts/file-uploads-and-signed-urls), [Documents](/features/documents), `apps/api/src/modules/files/`.
