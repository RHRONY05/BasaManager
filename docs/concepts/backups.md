# Backups

## What problem it solves

Databases are lost to bugs (a bad migration), mistakes (a wrong `DELETE`), and hardware. A backup you have
never restored is a hope, not a backup. The goals here: a copy every night, stored **somewhere else**, kept for
30 days, and a **weekly proof** that a copy can really be brought back.

**Analogy.** A fire-proof copy of your documents at a relative's house, and once a week you phone to check you
can read it.

## How it works here

1. **Nightly dump.** The VM's cron runs `backup.sh staging` at 03:00 and `backup.sh prod` at 03:10 (Dhaka time).
   It runs `pg_dump -Fc` (custom, compressed format) inside the Postgres container.
2. **Upload.** The dump goes to **Azure Blob Storage**: storage account `bmbackupsf1f2c5bb` in `rg-basamanager`,
   private container `backups`, blob `<env>/YYYY-MM-DD.dump`. One HTTPS `PUT` with a **SAS token** (a URL
   signature that allows only create/write/read/list on that one container, for 60 days). The script then reads
   the size back and compares it.
3. **Retention.** A lifecycle rule on the storage account deletes blobs older than 30 days. **Soft delete** (7 days)
   is on, so a dump that is overwritten or deleted by mistake (the SAS can write) can be undeleted for a week. Cost is cents.
4. **Before every deploy**, `deploy.sh` also writes a local dump to `/opt/basamanager/state/pre-deploy/` (last 5
   kept): the quick undo for a bad migration.
5. **Weekly restore drill.** `weekly.yml` (Monday 04:00 Dhaka) downloads the newest staging dump, starts a
   throwaway `postgres:17` container, creates the roles, restores with `--exit-on-error` and checks the archive.
   A red drill is the alarm: the backups are not usable.

What a dump contains: every table and row of one database (from V4 on: all tenants' data), not the Redis cache
and not Cloudinary files (Cloudinary keeps those).

## Diagram

```mermaid
flowchart LR
  C[cron 03:00 Dhaka] --> D[pg_dump -Fc in the postgres container]
  D --> U[HTTPS PUT with container SAS]
  U --> B[(Azure Blob: backups/env/date.dump)]
  B --> L[lifecycle: delete after 30 days]
  W[weekly.yml] --> G[download latest]
  B --> G
  G --> T[throwaway postgres:17]
  T --> R[pg_restore + checks]
```

## Gotchas

- **The SAS expires after 60 days** (about 2027-01-06 for the first one). Regenerate it with
  `infra/azure/create-backup-storage.sh`, update the secret, deploy ([Rotate a secret](/operations/rotate-a-secret)).
  If it lapses, nightly uploads fail.
- **A dump is plain data.** Anyone with it has every tenant's data: treat the container and SAS as secrets.
- **Restoring into live replaces the database** and needs you to type the environment name.
- **Roles are not in a `pg_dump` of one database.** `restore.sh` creates them first in the drill; on a new VM
  `deploy.sh` re-applies them from `infra/postgres/server-roles.sql`.
- **The dump holds everything in one database**, including uploaded-file records (not the files: Cloudinary keeps those) and the outbox; anything written after the dump (payments, queued mails) is not in it.

## Where in code

- `infra/scripts/backup.sh`, `infra/scripts/restore.sh`, `infra/azure/create-backup-storage.sh`
- `infra/postgres/server-roles.sql`, `.github/workflows/weekly.yml`
- Runbook: [Backup & restore drill](/operations/backup-and-restore)

## Self-check

<details>
<summary>1. Why store backups outside the VM?</summary>
If the VM dies or is deleted, a backup on its disk dies with it. The dump goes to Azure Blob Storage, a different service, so one failure cannot take out both.
</details>

<details>
<summary>2. What can the SAS token do, and what can it not do?</summary>
It is a signature on one container allowing create, write, read and list for 60 days. It cannot touch other containers or accounts, and it stops working when it expires. Because it can write, soft delete (7 days) protects against an overwrite.
</details>

<details>
<summary>3. How is a backup "verified" in this project, twice over?</summary>
The upload script reads the stored size back and compares it, and the weekly restore drill (`weekly.yml`) restores the newest staging dump into a throwaway `postgres:17` with `--exit-on-error`.
</details>

<details>
<summary>4. What happens if you restore last night's dump after a day of changes?</summary>
Everything written since the dump is lost: the restore replaces the database with the state at 03:00. That is why `deploy.sh` also takes a pre-deploy dump before each release.
</details>

<details>
<summary>5. Why is it fine that <code>backup.sh</code> needs no Azure CLI on the server?</summary>
It runs `pg_dump` in the container and uploads with one HTTPS `PUT` using the SAS URL, so only `curl` is needed.
</details>
