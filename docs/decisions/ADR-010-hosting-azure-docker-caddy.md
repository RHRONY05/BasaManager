# ADR-010: One Azure VM with Docker Compose, Caddy and Cloudflare DNS; backups to Azure Blob

- **Status:** accepted (planning 2026-11-07; region changed 2026-11-08; built in task V3)
- **Deciders:** Rony (owner) with the planning agent

## Context

The owner has Azure for Students credit and keeps the VM for about a month. Everything must be rebuildable on any Ubuntu server from the repo.

## Options considered

| Option                                                                     | For                             | Against                                                                   |
| -------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------- |
| A managed platform (Vercel, Render, App Service)                           | Less ops                        | Several paid or limited services; hides the pieces the owner should learn |
| Kubernetes                                                                 | Scales                          | Far too much for one small VM                                             |
| **One Standard B2s VM, Docker Compose, Caddy with automatic TLS** (chosen) | Cheap, understandable, scripted | One machine is one failure point; we run the OS                           |

## Decision

Staging and prod are separate Compose projects on the same VM (region indiasouthcentral, the closest allowed one). Caddy terminates TLS and forwards the real client IP. DNS is on Cloudflare (production proxied; staging and docs DNS-only because the free certificate does not cover names two levels deep). Nightly `pg_dump` of staging and prod goes to a private Azure Blob container with a 30-day lifecycle rule, and a weekly CI job proves a dump restores. Infra scripts and runbooks live in `infra/` and `docs/operations/`.

## Consequences

- A leaked deploy key is a leaked server (docker group is root-equivalent), so it is a separate key with environment rules.
- The first deploy of an environment cannot roll back.

## Where to see it

[Docker & the VPS](/concepts/docker-and-vps), [Backups](/concepts/backups), [Operations runbooks](/operations/), `infra/`.
