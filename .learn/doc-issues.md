# Doc issues

Places where existing docs disagree with the code. Found during the 2026-12-08 scan at `08ca679`.

- [docs/overview/repo-map.md](../docs/overview/repo-map.md) says the repo is "after task V1", that `packages/domain` is "Empty so far",
  and that "only the health module exists" in the API. In the code, `packages/domain/src/billing` and `maintenance` exist and
  `apps/api/src/modules/` has 17 modules. The page is stale (the tutor teaches the code, not that page).
