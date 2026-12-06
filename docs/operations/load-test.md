# Load test (k6)

A load test answers one question: _if many people use the app at once, does it stay fast and error-free?_ We use
[k6](https://k6.io), a tool that pretends to be many users. The script is `tests/load/smoke.js`; the targets come from
[Testing, "Load"](/concepts/testing-strategy).

| What the script does                                                                    | Target                       |
| --------------------------------------------------------------------------------------- | ---------------------------- |
| 50 virtual users for 5 min: tenant home + dues + bill detail, landlord dashboard, lists | p95 under 400 ms (reads)     |
| 5 tenant payment claims per second for 5 min (about 1500 claims)                        | p95 under 800 ms (writes)    |
| every request                                                                           | zero failed requests         |
| the VM while it runs                                                                    | memory under 85 percent used |

p95 means "95 of 100 requests were faster than this". A run **passes** only if k6 prints a green check mark next to
every threshold at the bottom and exits with code 0.

## Where to run it, and why (read this first)

The API limits each IP address to 300 requests a minute (and 10 logins a minute). One computer running 50 virtual
users sends far more than 300 requests a minute, so a test through the public address (`https://staging...`) would
mostly measure "429 Too many requests". Two ways around it, and we use the first:

1. **Run k6 on the VM, inside Docker's private network, straight at the API container**, with a different fake IP per
   virtual user (`SPOOF_XFF=1` sets `X-Forwarded-For: 198.18.x.y`). The API believes one proxy hop, so each user is
   rate-limited separately, like real people on different phones. This measures the API, database and Redis; it does
   **not** measure Caddy, TLS or the internet. It does share the VM's two CPUs with k6 itself, so it is a slightly
   pessimistic result.
2. Run it through the public address with fewer users (`VUS=3 CLAIM_RATE=1 BASE_URL=https://staging.basamanager.rhrony05.me`).
   Useful to see the real latency of the whole chain, not to load the server.

This only works on **staging**: never point `SPOOF_XFF` at production, and never run the 5-minute run against a
host you do not own.

## Prepare the data (once)

The script logs in as the seeded demo users and needs bills for `tenant6`, `tenant7`, `tenant8` (Rahman Tower).
Their password is `SEED_PASSWORD` in `/opt/basamanager/env/staging.env` on the VM; the script reads it from an
environment variable and never prints it.

1. Is staging seeded? `docker exec bm-staging-postgres-1 psql -U bm_owner -d basamanager_staging -At -c "select count(*) from users"`
   must be 11 or more. If it is 0: `docker exec bm-staging-api-1 node --import tsx prisma/seed.ts` (it takes a few seconds,
   and refuses to run on prod).
2. Generate and issue bills as the landlord, through the app's own API (the same calls the Billing screen makes):
   `POST /api/billing/run` and `POST /api/bills/issue-ready` with `{buildingId: <Rahman Tower>, month: "YYYY-MM"}` for the
   current and two previous months. This creates 9 issued bills. (Issuing sends a bill email per tenant to
   `@demo.test` addresses; harmless, they bounce.)

## Run it

On your laptop, from the repo root (needs the deploy SSH key; see [Deploy](/operations/deploy)):

```bash
DEPLOY_HOST=<vm public ip> bash tests/load/run-staging.sh
```

What the script does, so nothing is magic: it copies `smoke.js` to the VM, starts `mem-watch.sh` (one line every 5
seconds: memory used in percent and the load average), runs k6 **inside Docker on the VM**
(`grafana/k6`, about 100 MB, pulled once) attached to the private `bm-edge` network, straight at `staging-api:4000`,
and prints the k6 result, the VM's peak memory and k6's exit code. The demo password is read on the VM from
`/opt/basamanager/env/staging.env` into the container's environment; it is never printed or copied.

A quick trial first (about 20 seconds): `... run-staging.sh -e VUS=3 -e DURATION=20s -e CLAIM_RATE=1`.

While it runs, the script switches **off** the email and push channel of the "payment claim" notification for the
landlord and caretaker, and switches them back **on** in its teardown. The notification worker looks at the
preference when it delivers, not when the claim is made, so claims still queued after the teardown can try to send
email. (On staging every email currently fails anyway: the Resend sending domain is not verified; see "Known
gaps" below.) If a run is killed half way and the preferences stay off, re-run with `-e DURATION=1s`: its
teardown restores them.

## Clean up after a run

Each run leaves about 1500 pending payment claims (references starting `k6-`), their outbox rows and their in-app
notifications. They make the demo dashboard show "1500 pending claims". Remove them as the database owner, in one
transaction; only rows tied to a `k6-` reference are touched (on staging there are no real claims; if someone has
made real ones, delete only the in-app notifications that belong to the `k6-` claims instead of the whole type):

```bash
ssh deploy@<ip> 'docker exec -i bm-staging-postgres-1 psql -U bm_owner -d basamanager_staging -v ON_ERROR_STOP=1' <<'SQL'
BEGIN;
CREATE TEMP TABLE k6_pay AS SELECT id FROM payments WHERE reference LIKE 'k6-%' AND status = 'pending_claim';
SELECT count(*) AS k6_claims FROM k6_pay;                       -- should be what the run printed as claims_created
DELETE FROM outbox WHERE type = 'payment.claim_submitted' AND payload->>'paymentId' IN (SELECT id::text FROM k6_pay);
DELETE FROM notifications WHERE type = 'payment.claim_submitted';
DELETE FROM payments WHERE id IN (SELECT id FROM k6_pay);
COMMIT;
SQL
```

## How to read the result

The block `THRESHOLDS` at the end says pass or fail per target; `http_req_duration{kind:read}` and `{kind:write}`
are the two latency numbers; `http_req_failed` is the share of failed requests (must be 0.00 percent). Anything
over a target: write down by how much, and look at `docker logs bm-staging-api-1` and
`docker stats --no-stream` for the cause (see [Reading logs](/operations/reading-logs-and-sentry)).

## Results

One row per run. "Direct" = k6 on the VM at the API container with a fake IP per user (the official run);
"edge" = k6 on a laptop in Bangladesh through the public address.

| Date (UTC) | Setup                                                                                | Reads p95 | Writes p95 | Failed requests | Peak VM memory (start) | Verdict                                      |
| ---------- | ------------------------------------------------------------------------------------ | --------- | ---------- | --------------- | ---------------------- | -------------------------------------------- |
| 2026-12-06 | direct, 50 VUs + 5 claims/s, 5 min (`run-staging.sh`), 20 910 requests, 1 501 claims | 92.8 ms   | 92.3 ms    | 0 (0.00%)       | 59.7% (53.5%)          | pass                                         |
| 2026-12-06 | direct, same script, earlier ad-hoc run                                              | 81.2 ms   | 83.5 ms    | 0 (0.00%)       | 58.6% (53.0%)          | pass                                         |
| 2026-12-06 | edge, 3 VUs + 1 claim/s, 30 s (real latency of the whole chain)                      | 152 ms    | 141 ms     | 0 (0.00%)       | not measured           | pass                                         |
| 2026-12-06 | edge, 50 VUs + 5 claims/s, 30 s (all users share one IP)                             | 604 ms    | 486 ms     | 84% (HTTP 429)  | not measured           | expected fail: per-IP rate limit (see above) |

Notes on the official run: the VM has 2 vCPUs and the load average peaked at 2.6, so the CPUs were saturated; k6 itself
shares them (a separate load generator would show slightly better numbers). Production (`bm-prod-*`) runs on the same
VM and was idle. Slowest single request: 1.06 s (a one-off at the start of the run).

## Known gaps found while preparing this test

- **Staging database schema differs from the migrations.** Staging was created before the V4 migrations were
  edited in place, so for example `meter_readings` has the old unique index `(unit_id, period_month)`. As a result
  `db:seed` stops with `42P10 there is no unique or exclusion constraint matching the ON CONFLICT specification` after
  creating the org, buildings, units and leases, so there are no seeded bills or payments, and `PUT /readings` on staging
  would fail the same way. The fix is to re-create the staging database from zero (drop it, run the deploy, run the
  seed). The load test works around it with Rahman Tower bills made through the app's API (see "Prepare the data").
- **Email is not sent from staging.** Every outbox email fails with `550 The notify.basamanager.rhrony05.me domain is
not verified` (Resend). Verify the domain in Resend (DNS records on Cloudflare) before the owner tests sign-up or
  invites on staging.
