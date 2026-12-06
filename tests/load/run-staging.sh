#!/usr/bin/env bash
# Runs tests/load/smoke.js against staging FROM THE VM (inside Docker's private network, straight at the API container,
# one fake client IP per virtual user) and records the VM's memory while it runs. See docs/operations/load-test.md.
#
#   DEPLOY_HOST=<vm ip> bash tests/load/run-staging.sh            # the full 50 VU x 5 min run
#   DEPLOY_HOST=<vm ip> bash tests/load/run-staging.sh -e VUS=3 -e DURATION=20s -e CLAIM_RATE=1   # quick trial
#
# Extra arguments are passed to `docker run` (use them for `-e` overrides). The demo password is read ON the VM from
# /opt/basamanager/env/staging.env and goes straight into the container's environment: it is never printed or copied.
set -euo pipefail
HOST="${DEPLOY_HOST:?set DEPLOY_HOST to the VM public IP (docs/operations/deploy.md)}"
KEY="${SSH_KEY:-$HOME/.ssh/basamanager_deploy_ed25519}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SSH=(ssh -i "$KEY" -o BatchMode=yes "deploy@$HOST")
REMOTE=/tmp/bm-load
EXTRA=("$@")

"${SSH[@]}" "mkdir -p $REMOTE"
scp -q -i "$KEY" "$HERE/smoke.js" "$HERE/mem-watch.sh" "deploy@$HOST:$REMOTE/"
"${SSH[@]}" "rm -f $REMOTE/mem.txt; chmod +x $REMOTE/mem-watch.sh; (nohup $REMOTE/mem-watch.sh $REMOTE/mem.txt >/dev/null 2>&1 & echo \$! > $REMOTE/mem.pid)"
trap '"${SSH[@]}" "kill \$(cat $REMOTE/mem.pid) 2>/dev/null || true" || true' EXIT

# Pass the extra -e flags through (quoted) and keep SEED_PASSWORD out of the local shell.
EXTRA_Q=""
if [ "${#EXTRA[@]}" -gt 0 ]; then printf -v EXTRA_Q '%q ' "${EXTRA[@]}"; fi
set +e
"${SSH[@]}" "export SEED_PASSWORD=\$(grep -m1 '^SEED_PASSWORD=' /opt/basamanager/env/staging.env | cut -d= -f2-)
docker run --rm -i --network bm-edge -e SEED_PASSWORD \
  -e BASE_URL=http://staging-api:4000 -e ORIGIN=https://staging.basamanager.rhrony05.me -e SPOOF_XFF=1 $EXTRA_Q \
  grafana/k6:latest run - < $REMOTE/smoke.js"
K6_EXIT=$?
set -e

echo
echo "== VM memory during the run (used = total - available) =="
"${SSH[@]}" "sort -t= -k2 -n $REMOTE/mem.txt | tail -1 | sed 's/^/peak:     /'; head -1 $REMOTE/mem.txt | sed 's/^/start:    /'"
echo "k6 exit code: $K6_EXIT (0 = every threshold passed)"
exit "$K6_EXIT"
