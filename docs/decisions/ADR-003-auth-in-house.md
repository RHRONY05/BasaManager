# ADR-003: Authentication built in-house on proven primitives

- **Status:** accepted (planning, 2026-11-07; built in task V5)
- **Deciders:** Rony (owner) with the planning agent

## Context

Landlords, caretakers and tenants sign in with email and password or Google. The owner must be able to explain every step of sign-in, and a hosted identity product would hide those steps.

## Options considered

| Option                                                                          | For                                                                               | Against                                                                                             |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Hosted identity provider (Auth0, Clerk, Firebase Auth)                          | Less code to own; features included                                               | Black box for the learning goal; per-user pricing; membership per organisation does not map cleanly |
| Sessions only (server-side cookie sessions)                                     | Simple, easy revocation                                                           | Every request hits the session store                                                                |
| Built in-house: short JWT access token + rotating opaque refresh token (chosen) | Each part is a known primitive; revocation still works through the sessions table | We own the security of it, so it needs careful tests and review                                     |

## Decision

argon2id password hashes; a 15-minute JWT access token and an opaque 30-day refresh token stored only as a hash, rotating on every use, with reuse detection that kills the whole token family; both in httpOnly, Secure, SameSite=Lax cookies; a CSRF header check on unsafe methods; Google sign-in through `arctic` with PKCE and state; email verification, invite tokens, password reset; rate limits and an account lockout. Membership and role are per organisation, so one email can hold several.

## Consequences

- The lockout answers like a wrong password (V16), so it cannot be used to discover which emails exist; the owner gets an alert email instead.
- Rotation races (two tabs refreshing at once) needed an atomic conditional update plus a browser lock (see PROGRESS decisions, V5 review).
- Unverified accounts cannot create data or send mail (`403 EMAIL_NOT_VERIFIED`, V16).

## Where to see it

[Auth & accounts](/features/auth), [Authentication & sessions](/concepts/authentication-and-sessions), `apps/api/src/modules/auth/`.
