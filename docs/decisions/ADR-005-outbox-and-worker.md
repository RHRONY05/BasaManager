# ADR-005: Notifications and scheduled work through an outbox table and a worker

- **Status:** accepted (planning, 2026-11-07; built in tasks V8 and V11)
- **Deciders:** Rony (owner) with the planning agent

## Context

Sending an email or push must not be lost if the process dies, and must not happen for a change that was rolled back. Monthly bills, late fees and reminders must run once even if two worker processes are alive.

## Options considered

| Option                                                                                                 | For                                                            | Against                                                                                        |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Send directly inside the request                                                                       | Simplest                                                       | A crash or rollback leaves the app and the world disagreeing; SMTP slowness blocks the request |
| A message queue service (RabbitMQ, SQS)                                                                | Purpose built                                                  | One more service to run and explain on a small VM                                              |
| Postgres **outbox table** written in the same transaction, delivered by a worker with retries (chosen) | Atomic with the change; no new infrastructure; easy to inspect | Delivery is polling, so a mail can be up to a minute late                                      |

## Decision

Events are inserted into the `outbox` table in the same transaction as the change. The worker (`apps/worker`) claims rows with `FOR UPDATE SKIP LOCKED`, delivers email and push, and retries with backoff. Cron jobs (`node-cron`) are guarded twice: a Redis lock per job and database unique constraints, so a double run does nothing the second time.

## Consequences

- The `outbox` rows can contain a raw invite token until delivered, so the table is internal and `bm_app` has no read grant on it.
- Delivery is at-least-once, so handlers must tolerate a repeat.

## Where to see it

[Notification pipeline (outbox)](/concepts/notification-pipeline-outbox), [Background jobs & cron](/concepts/background-jobs), [Idempotency](/concepts/idempotency), `apps/worker/src/jobs/`.
