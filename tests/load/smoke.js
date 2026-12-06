// k6 load smoke for BasaManager staging (09-TESTING.md "Load", task V16).
//
//   50 virtual users for 5 minutes mixing tenant home, bill detail, landlord dashboard and list pages,
//   plus 5 requests per second of tenant payment-claim submissions.
//   Thresholds: reads p95 < 400 ms, writes p95 < 800 ms, zero failed requests, every check passes.
//
// Run it (see docs/operations/load-test.md for the full step-by-step, including the data it needs):
//   docker run --rm -i --network bm-edge -e BASE_URL=http://staging-api:4000 -e ORIGIN=https://staging.basamanager.rhrony05.me \
//     -e SPOOF_XFF=1 -e SEED_PASSWORD="$PW" grafana/k6 run - < tests/load/smoke.js
//
// Environment:
//   BASE_URL       where to send requests (no trailing slash). Default: the staging site through Caddy.
//   ORIGIN         the site's public origin (the API checks the Origin header on every POST/PUT). Default: staging.
//   SEED_PASSWORD  the demo users' password (staging.env on the VM). Never printed, never written to a file.
//   SPOOF_XFF=1    give every VU its own X-Forwarded-For (198.18.x.y). Only works when you talk to the API container
//                  directly (it trusts exactly one proxy hop); through Caddy the header is replaced by the real
//                  client IP, so all VUs share ONE IP and hit the per-IP limiters (300 requests/min), see the runbook.
//   VUS / DURATION / CLAIM_RATE   override 50 / 5m / 5 for a quick trial.
//   NOTIFY_OFF=0   do not touch the demo staff's notification preferences (default: email and push for
//                  payment.claim_submitted are switched off for the run and switched back in teardown, so 1500 claims
//                  do not send 1500 real emails through Resend).
import http from 'k6/http';
import { check, sleep, fail } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'https://staging.basamanager.rhrony05.me').replace(/\/$/, '');
const ORIGIN = __ENV.ORIGIN || 'https://staging.basamanager.rhrony05.me';
const PASSWORD = __ENV.SEED_PASSWORD || '';
const SPOOF_XFF = __ENV.SPOOF_XFF === '1';
const VUS = Number(__ENV.VUS || 50);
const DURATION = __ENV.DURATION || '5m';
const CLAIM_RATE = Number(__ENV.CLAIM_RATE || 5);
const NOTIFY_OFF = __ENV.NOTIFY_OFF !== '0';
const CLAIM_TYPE = 'payment.claim_submitted';

// Demo users created by `db:seed` (apps/api/prisma/seed.ts). Tenants 6-8 are the Rahman Tower leases that get bills in
// the runbook's data preparation step.
const LANDLORD = 'landlord@demo.test';
const CARETAKER = 'caretaker@demo.test';
const TENANTS = ['tenant6@demo.test', 'tenant7@demo.test', 'tenant8@demo.test'];

const claimsCreated = new Counter('claims_created');

export const options = {
  scenarios: {
    browse: {
      executor: 'constant-vus',
      vus: VUS,
      duration: DURATION,
      exec: 'browse',
    },
    claims: {
      executor: 'constant-arrival-rate',
      rate: CLAIM_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 20,
      maxVUs: 60,
      exec: 'submitClaim',
    },
  },
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<400'],
    'http_req_duration{kind:write}': ['p(95)<800'],
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

// A fresh cookie jar per request: we send the Cookie header ourselves. k6's per-VU jar would otherwise replay the Secure
// cookies of earlier responses over https (not over plain http), and the API's CSRF check would then reject a login POST.
function fresh(params) {
  return Object.assign({ jar: new http.CookieJar() }, params);
}

function vuIp(n) {
  return `198.18.${(n >> 8) & 255}.${n & 255}`;
}

function baseHeaders(session, n) {
  const h = {
    Origin: ORIGIN,
    Cookie: session.cookie,
    'X-CSRF-Token': session.csrf,
  };
  if (session.org) h['X-Org-Id'] = session.org;
  if (SPOOF_XFF) h['X-Forwarded-For'] = vuIp(n);
  return h;
}

function get(session, path, name, n) {
  const res = http.get(
    `${BASE_URL}${path}`,
    fresh({
      headers: baseHeaders(session, n),
      tags: { kind: 'read', name },
    }),
  );
  check(res, { [`${name} 200`]: (r) => r.status === 200 });
  return res;
}

function sendJson(method, session, path, body, name, n) {
  const res = http.request(
    method,
    `${BASE_URL}${path}`,
    JSON.stringify(body),
    fresh({
      headers: Object.assign({ 'Content-Type': 'application/json' }, baseHeaders(session, n)),
      tags: { kind: 'write', name },
    }),
  );
  return res;
}

// Logs in once per account in setup() (the login limiter allows 10 per minute per IP; the run needs 5), then every VU
// reuses the access-token cookie (15 minutes, longer than the run).
function login(email, n) {
  const headers = { 'Content-Type': 'application/json', Origin: ORIGIN };
  if (SPOOF_XFF) headers['X-Forwarded-For'] = vuIp(n);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ email, password: PASSWORD }),
      fresh({ headers, tags: { kind: 'setup', name: 'login' } }),
    );
    if (res.status === 429) {
      sleep(20); // rate limited: wait for the window to pass
      continue;
    }
    if (res.status !== 200) fail(`login for ${email} failed with status ${res.status}`);
    const cookies = res.cookies;
    const at = cookies.bm_at && cookies.bm_at[0].value;
    const csrf = cookies.bm_csrf && cookies.bm_csrf[0].value;
    if (!at || !csrf) fail(`login for ${email} returned no session cookies`);
    const cookie = `bm_at=${at}; bm_csrf=${csrf}`;
    const me = http.get(
      `${BASE_URL}/api/me`,
      fresh({ headers: { Cookie: cookie, Origin: ORIGIN }, tags: { kind: 'setup' } }),
    );
    const memberships = me.json('data.memberships') || [];
    return { cookie, csrf, org: memberships.length ? memberships[0].orgId : null };
  }
  return fail(`login for ${email} kept getting 429`);
}

function setPrefs(session, enabled, n) {
  // Retries on 429: when a run goes through Caddy from one IP the limiter may still be tripped when teardown runs.
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = sendJson(
      'PUT',
      session,
      '/api/notification-preferences',
      {
        preferences: [
          { type: CLAIM_TYPE, channel: 'email', enabled },
          { type: CLAIM_TYPE, channel: 'push', enabled },
        ],
      },
      'prefs',
      n,
    );
    if (res.status === 200) return;
    if (res.status !== 429) fail(`could not set notification preferences (status ${res.status})`);
    sleep(15);
  }
  fail('could not set notification preferences (kept getting 429)');
}

export function setup() {
  if (!PASSWORD) fail('set SEED_PASSWORD (the demo users password, see the runbook)');
  const landlord = login(LANDLORD, 1);
  const caretaker = login(CARETAKER, 2);
  const tenants = TENANTS.map((email, i) => {
    const s = login(email, 3 + i);
    const bills = http.get(
      `${BASE_URL}/api/bills?limit=20`,
      fresh({ headers: baseHeaders(s, 3 + i), tags: { kind: 'setup' } }),
    );
    const billIds = (bills.json('data') || []).map((b) => b.id);
    const lease = http.get(
      `${BASE_URL}/api/leases/active`,
      fresh({ headers: baseHeaders(s, 3 + i), tags: { kind: 'setup' } }),
    );
    const leaseId = lease.json('data.id');
    if (billIds.length === 0 || !leaseId) {
      fail(`${email} has no bills or no active lease: prepare the data first (docs/operations/load-test.md)`);
    }
    return Object.assign(s, { billIds, leaseId });
  });
  if (NOTIFY_OFF) {
    setPrefs(landlord, false, 1);
    setPrefs(caretaker, false, 2);
  }
  return { landlord, caretaker, tenants, runId: Date.now().toString(36) };
}

export function teardown(data) {
  if (NOTIFY_OFF) {
    setPrefs(data.landlord, true, 1);
    setPrefs(data.caretaker, true, 2);
  }
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// One iteration of what a person does, then a think-time of 1-3 s.
export function browse(data) {
  const n = __VU;
  const roll = Math.random();
  if (roll < 0.6) {
    // Tenant: home screen, then maybe a bill.
    const t = data.tenants[n % data.tenants.length];
    get(t, '/api/dashboard/tenant', 'GET /dashboard/tenant', n);
    get(t, '/api/dues', 'GET /dues', n);
    if (Math.random() < 0.7) get(t, `/api/bills/${pick(t.billIds)}`, 'GET /bills/:id', n);
    if (Math.random() < 0.3) get(t, '/api/bills?limit=20', 'GET /bills', n);
  } else if (roll < 0.8) {
    // Landlord: dashboard.
    get(data.landlord, '/api/dashboard/landlord', 'GET /dashboard/landlord', n);
    if (Math.random() < 0.5) get(data.landlord, '/api/buildings', 'GET /buildings', n);
  } else {
    // Staff list pages.
    const who = Math.random() < 0.7 ? data.landlord : data.caretaker;
    get(who, '/api/bills?limit=20', 'GET /bills (staff)', n);
    get(who, '/api/payments?limit=20', 'GET /payments', n);
    if (Math.random() < 0.5) get(who, '/api/leases', 'GET /leases', n);
    if (Math.random() < 0.5) get(who, '/api/maintenance?active=true&limit=20', 'GET /maintenance', n);
  }
  sleep(1 + Math.random() * 2);
}

// A tenant says "I paid by bKash". The reference is unique and starts with k6-, so the runbook's cleanup can find these rows.
export function submitClaim(data) {
  const n = 100 + __VU;
  const t = data.tenants[__ITER % data.tenants.length];
  const paidOn = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10); // today in Asia/Dhaka
  const res = sendJson(
    'POST',
    t,
    '/api/payments/claims',
    {
      leaseId: t.leaseId,
      amountPoisha: 10000,
      method: 'bkash',
      reference: `k6-${data.runId}-${__VU}-${__ITER}`,
      paidOn,
    },
    'POST /payments/claims',
    n,
  );
  const ok = check(res, { 'claim 2xx': (r) => r.status >= 200 && r.status < 300 });
  if (ok) claimsCreated.add(1);
}
