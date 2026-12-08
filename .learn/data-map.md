# Data map

Every place this project keeps data. The first table comes from the scan. The second
grows as features are learned. The project's own detailed version is [docs/overview/data-map.md](../docs/overview/data-map.md).

## Where data can live

| Store                                         | Kind                           | What it is used for                                    |
| --------------------------------------------- | ------------------------------ | ------------------------------------------------------ |
| PostgreSQL 17 (`bm_app` / `bm_worker` roles)  | Database, RLS per organisation | All business data, sessions, outbox                    |
| Redis                                         | Cache/lock store               | Rate-limit counters, cron job locks, Socket.io adapter |
| Cloudinary (prod) or local disk (dev/test)    | Object storage                 | Private files: photos, documents, PDFs                 |
| Browser cookies (`bm_at`, `bm_rt`, `bm_csrf`) | Client                         | Access token, refresh token, CSRF token                |
| Browser service worker cache `bm-precache-v1` | Client                         | Offline app shell                                      |
| TanStack Query cache                          | Client memory                  | Fetched API data                                       |
| Azure Blob Storage                            | Object storage                 | Nightly `pg_dump` backups                              |

## What is kept where

| Data | Lives in | Created when | Who reads it | Gone when | Learned in |
| ---- | -------- | ------------ | ------------ | --------- | ---------- |
