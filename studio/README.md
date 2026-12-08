# AMIN CONFIG STUDIO

**Ultimate network & configuration engine.** A Cloudflare Workers application that turns a typed form into a real
`nginx.conf`, a `wrangler.jsonc`, a WireGuard profile or a Terraform file; validates what you paste with a rule engine that
knows the mistakes people actually make; measures DNS, headers, CIDR blocks and certificates; and manages a Cloudflare
account without ever handing the API token to the browser.

Everything in this document describes code in this repository. Nothing is aspirational: if a screen is described here,
`studio/scripts/smoke.mjs` exercises it against a real Worker and a real database.

```
Cloudflare Workers · TypeScript · Hono · D1 · KV · R2 · Workers AI · Wrangler
React 18 · Vite 6 · Tailwind 3 · Monaco · Zod-ready validation layer · Vitest · Playwright-ready smoke harness
```

---

## 1. Quick start (local)

```bash
npm install
npm run studio:migrate:local          # create the local D1 schema
npm run studio:build                  # the Worker serves the SPA from ./web/dist
cd studio && npx wrangler dev --port 8787 --local   # API + UI on http://127.0.0.1:8787
```

For a hot-reloading UI in front of that Worker:

```bash
npm run studio:dev                    # Vite on http://0.0.0.0:5173, /api proxied to :8787
```

The first page you see asks for the owner account: e-mail, name, password (10 characters minimum). That account is the
`owner` role; further accounts are created through `POST /api/auth/users` (admin) and can be `admin` or `member`.

### Running the tests

```bash
npm run studio:typecheck   # tsc for the Worker and for the UI, both strict
npm run studio:test        # 70 unit tests (vitest) over the engine libraries
npm run studio:smoke       # 47 integration checks against a running Worker
```

`studio:smoke` talks to whatever `BASE_URL` points at (`http://127.0.0.1:8787` by default). It creates a throwaway
account, walks every route group, and exits non-zero on the first broken promise. CI runs it on every push — see
`.github/workflows/studio.yml`.

---

## 2. Deploying

**Live now:** <https://amin-config-studio.amin-ck.workers.dev> — deployed by the `Studio` workflow, which verified
`/healthz`, `/api/auth/status` and the page after publishing. The first visit asks for the owner account; until someone
creates it, any visitor can, so claim it immediately.

The studio is its own Worker (`amin-config-studio`) with its own D1 database (`amin-studio-db`), KV namespace
(`amin-studio-cache`) and R2 bucket (`amin-studio-files`). It never touches the Zeus panel, which keeps the name `zeus`
and its own database.

### Through GitHub Actions (what this repository uses)

1. Repository → **Settings → Secrets and variables → Actions** → `DEPLOY_ENV` must contain:

   ```
   CLOUDFLARE_ACCOUNT_ID=...
   CLOUDFLARE_API_TOKEN=...
   ```

   Required: **Workers Scripts:Edit**, **D1:Edit**, **Account Settings:Read** (to read the workers.dev subdomain).
   Optional but recommended: **Workers KV Storage:Edit** (the cache binding) and **Workers R2 Storage:Edit** (the file
   bucket — the account must also have R2 enabled, otherwise the API answers `10042`).

   Both optional bindings are genuinely optional: when the token cannot create them the deploy script says so once,
   leaves them out of the generated config, and the Worker runs without them — `/api/auth/status` reports
   `storage: {kv:false, r2:false}` and the health panel shows them as *not configured* instead of pretending. This is
   how the current deployment runs: the shared token has D1 and Workers access but no KV, and the account has no R2.
2. Actions → **Studio** → *Run workflow*, or push a change under `studio/` (or edit `deploy/STUDIO_REQUEST`).

The workflow runs the typecheck, the unit tests, a **real integration job** (`wrangler dev` + migrations + smoke test),
and only then deploys. The deploy step prints the live address and verifies `/healthz`, `/api/auth/status` and the page
itself before it finishes, and warns loudly while the instance is still unclaimed.

To run the full 47-assertion suite against the live instance (it creates a few rows in the production database):

```bash
BASE_URL=https://amin-config-studio.amin-ck.workers.dev \
SMOKE_EMAIL=you@example.com SMOKE_PASSWORD='…' node studio/scripts/smoke.mjs
```

### By hand

```bash
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... node scripts/deploy-studio.mjs
# or: export DEPLOY_ENV=$'CLOUDFLARE_ACCOUNT_ID=...\nCLOUDFLARE_API_TOKEN=...'
```

`--dry-run` explains the plan without contacting anyone. The script creates what is missing, writes
`studio/wrangler.deploy.jsonc` (git-ignored, it contains your account's real ids), applies migrations, builds the UI,
deploys, then polls `/healthz` and reports the address.

---

## 3. Configuration

| Binding | Kind | Why it is needed |
| --- | --- | --- |
| `DB` | D1 | everything persistent: users, sessions, configs, versions, automations, audit |
| `CACHE` | KV | health probe, short-lived lookups; optional (the app degrades gracefully) |
| `FILES` | R2 | large backups and attachments; optional |
| `AI` | Workers AI | the `/api/explain` model call; optional — the offline explainer always works |
| `ASSETS` | static assets | the built React app |
| `STUDIO_KEY` | secret (**recommended**) | the AES-GCM key for stored Cloudflare tokens |
| `ALLOWED_ORIGINS` | var | extra origins allowed to call the API (e.g. the Vite dev server) |
| `ENVIRONMENT`, `VERSION` | vars | shown in the UI and in `/healthz` |

Cron: `*/5 * * * *`. Every tick runs due automations; the 03:00 UTC tick also applies retention (sessions, runs, audit).

### Why `STUDIO_KEY` is recommended

Cloudflare API tokens are stored encrypted (AES-GCM, 96-bit IV, `v1.<iv>.<ciphertext>`). The key that encrypts them is
read from `STUDIO_KEY` when that secret exists; otherwise the Worker generates a random key once and keeps it in the
`settings` table. Both work. A Worker secret is better because a database dump alone then cannot decrypt anything, and
`/api/admin/health` reports which source is in use so this is never a guess.

---

## 4. What is in the box

### 4.1 Twenty-eight formats

Ten data syntaxes are parsed and re-serialised (`parseData` / `serializeData`), eighteen generators build files from a
typed form (`normalize` → `generate`). Every generator carries a `FieldSpec[]`; the same description draws the form in the
browser, fills the defaults, and validates the input on the server.

| Data syntaxes | Generators |
| --- | --- |
| `json`, `json5`, `jsonc`, `yaml`, `toml` | `nginx`, `caddy`, `apache` |
| `ini`, `env`, `properties`, `csv`, `xml` | `compose`, `dockerfile`, `systemd`, `k8s`, `terraform` |
| | `github-actions`, `gitlab-ci`, `wrangler`, `workers` |
| | `dns`, `waf`, `access`, `r2`, `sql`, `markdown` |

Conversions are honest. `json → yaml` parses then re-serialises. `json → nginx` feeds the object into the generator.
`nginx → json` only succeeds when the generator's output language can be parsed back — otherwise the API says so instead
of inventing a document.

### 4.2 Validation engine (`studio/api/src/lib/validate.ts`)

Two halves:

* **syntax** — a real parse, plus `json-locate.ts`, a small scanner that turns V8's "Unexpected token ','" into
  `line 3, column 8` for the editor;
* **security rules** — plaintext secrets, embedded private keys, `http://`, wildcard CORS, `ssl_verify off`, `TLSv1`/
  `TLSv1.1`, `ssl_ciphers` with RC4/3DES, `USER root`, `privileged: true`, `:latest` tags, host networking,
  administrative ports open to `0.0.0.0/0`, `PasswordAuthentication yes`, `PermitRootLogin yes`, `chmod 777`,
  `server_tokens on`, plus "missing" rules (no rate limiting, no security headers).

Each finding carries a level (`error`/`security`/`warning`/`info`), a line number, an explanation and a fix. The health
score is `100 − (12·security + 15·error + 4·warning + info)`, floored at 0.

### 4.3 Network lab (`studio/api/src/lib/cidr.ts`, `x509.ts`, `routes/network.ts`)

* **DNS** — three DoH resolvers (Cloudflare, Google, Quad9) queried in parallel, answers compared for propagation.
* **Headers** — fetches the URL with `redirect: 'manual'`, walks up to six hops, audits HSTS/CSP/XCTO/XFO/Referrer-Policy/
  Permissions-Policy, reports CORS, cache status, cookie flags and a score.
* **TLS** — a real X.509 reader (DER → subject, issuer, serial, validity, SANs, key algorithm and size, self-signed,
  expiry) for a certificate you paste. There is no certificate API in Workers, so this is offline by design — and it is
  documented as such in the UI.
* **Addresses** — BigInt IPv4/IPv6 arithmetic: network, netmask, wildcard, broadcast, first/last host, host count,
  scope, subnet splitting, containment, and range → smallest CIDR set.
* **Diagnostics** — A/AAAA, HTTPS reachability, HSTS, banner, CSP, HTTP→HTTPS redirect, each with a pass/fail.

No DPI evasion, no traffic disguising, no circumvention. The connection-profile workspace manages WireGuard, OpenVPN,
SSH, SOCKS5/HTTP proxy, TLS and DNS configurations for infrastructure you operate.

### 4.4 Cloudflare control centre (`routes/cloudflare.ts`)

Add an account with a token; the Worker verifies it against `/user/tokens/verify`, encrypts it, and stores a hint
(`a1b234…cdef`). From then on everything is server-side:

* inventory: Workers, D1, KV, R2, Queues, zones (partial failures are reported, not hidden);
* DNS record creation, cache purge (files or everything);
* Worker deploy (`PUT /workers/scripts/<name>` with multipart metadata, as wrangler does) and rollback through
  `/versions` + `/deployments`, both recorded in `deployments`;
* a **guarded passthrough** (`POST /api/cloudflare/accounts/:id/raw`) restricted to `/accounts`, `/zones`, `/user`,
  `/graphql`, with methods GET/POST/PUT/PATCH/DELETE, `confirm: true` required for DELETE, and every call written to the
  audit log. Responses are scrubbed: fields matching `token|secret|key_value|password` come back as `«redacted»`.

### 4.5 The rest, briefly

* **Workspace** — projects and files, configurations with version history and one-click restore, connection profiles
  (secrets masked on read; `?raw=1` is an explicit choice), backups with retention.
* **Automations** — cron (`parseCron`/`nextRuns`, UTC, named months and days), signed webhooks
  (`X-Studio-Signature: sha256=<hmac>` over `timestamp.body`, five-minute replay window), conditions
  (`eq|neq|contains|gt|lt|exists`, all/any), and actions `validate | snapshot | cleanup | notify | webhook` that stop at
  the first failure and are written to `automation_runs`.
* **Templates** — twelve seeded files (nginx, Caddy, WireGuard, wrangler+D1, cache rules, WAF, Access, compose,
  Dockerfile, GitHub Actions, Kubernetes, env) that install into your configurations; you can publish your own.
* **Builder** — compose your own schema (nested objects, arrays, enums, patterns, min/max, conditional visibility),
  drag fields to reorder, fill the generated form, export JSON/YAML/ENV, and save the schema with the configuration.
* **Workbench** — several Monaco documents, split diff computed server-side with a real LCS, structural JSON diff,
  collapsible tree view, pretty/minify.
* **Theming** — six presets (Midnight, AMOLED, Cyberpunk, Neon, Graphite, Arctic) plus a custom accent, applied through
  CSS variables on `<html>`; Persian/English with true RTL/LTR switching and Persian digits.

---

## 5. HTTP API

All routes are under `/api`. Sessions are HttpOnly cookies; unsafe methods need `X-CSRF-Token` (returned by
`/api/auth/me`). API keys (`azk_<prefix>_<secret>`) work as `Authorization: Bearer` and skip CSRF.

| Method & path | What it does |
| --- | --- |
| `GET /healthz` | liveness + database probe (outside `/api`) |
| `GET /api/auth/status` | first-run state, version, which bindings are present |
| `POST /api/auth/setup` | create the owner account (only when the database has no users) |
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | session lifecycle |
| `PUT /api/auth/settings` | theme, language, density, sidebar, widgets |
| `GET/POST/DELETE /api/auth/api-keys` | scoped API keys (the secret is shown once) |
| `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id` | device list |
| `GET/POST/PATCH /api/auth/users` | user administration (admin/owner) |
| `GET /api/formats`, `GET /api/formats/:id` | the registry of 28 formats |
| `POST /api/generate`, `/parse`, `/validate`, `/convert`, `/diff`, `/format`, `/redact` | the engine |
| `POST /api/explain`, `/optimize` | explanation with Workers AI, falling back to the offline analyser |
| `GET /api/stats` | dashboard numbers, computed from D1 |
| `GET/POST /api/templates`, `POST /api/templates/:slug/install` | marketplace |
| `GET/POST/PATCH/DELETE /api/projects`, `/configurations`, `/profiles`, `/backups` | workspace |
| `GET /api/configurations/:id/versions`, `POST …/restore/:version`, `POST …/validate` | history |
| `GET /api/network/dns`, `POST /api/network/headers/inspect`, `/headers/audit`, `/tls/parse`, `GET /api/network/cidr`, `POST /api/network/cidr/check`, `/cidr/summarize`, `GET /api/network/diagnostics` | network lab |
| `GET/POST/DELETE /api/cloudflare/accounts`, `POST …/check`, `GET …/resources`, `POST …/dns`, `/cache/purge`, `/raw`, `/workers/:script/deploy\|rollback` | control centre |
| `GET/POST/PATCH/DELETE /api/automations`, `POST …/run`, `GET …/runs` | automations |
| `POST /api/webhooks/:id` | the signed public webhook (no session) |
| `GET /api/admin/overview`, `/audit`, `/health`, `/settings`, `/plugins`, `/rate-limits`, `/export`, `POST /maintenance/cleanup` | administration |

Errors are JSON: `{ "error": "…", "code": "csrf|unauthenticated|forbidden|…", "requestId": "…" }`. Every response
carries `x-request-id` and `server-timing`.

---

## 6. Security model

* Passwords: PBKDF2-SHA256, 120 000 iterations, 16-byte salt, per-password. Login is throttled per IP (20/15 min) and
  per e-mail (8/15 min); failures are audited.
* Sessions: 32-byte random token in an HttpOnly, SameSite=Lax cookie (`Secure` on https); D1 stores only its SHA-256.
  7-day lifetime. Changing a password drops every other session.
* CSRF: a per-session token in `X-CSRF-Token`, plus an Origin/Referer check for browser requests.
* RBAC: `owner` → `admin` → `member`, enforced per route (`requireRole`), not only in the UI.
* Rate limiting: fixed windows in D1, so it survives cold starts; DNS lookups, HTTP inspections and diagnostics are
  limited per user.
* Audit trail: logins, config changes, restores, backups, automation runs, Cloudflare calls, exports, maintenance.
* Cloudflare tokens: AES-GCM at rest, never returned, scrubbed from upstream payloads, and the health endpoint states
  whether the key comes from a Worker secret or the database.
* Static assets ship a `_headers` file with a CSP that allows local scripts and the Monaco workers, nothing else.

---

## 7. Data model (`api/migrations/0001_init.sql`)

24 tables with foreign keys and indexes on the hot paths: `users`, `sessions`, `api_keys`, `projects`, `project_files`,
`configurations`, `config_versions`, `validation_results`, `templates`, `template_versions`, `template_favorites`,
`deployments`, `network_profiles`, `network_profile_versions`, `automations`, `automation_runs`, `cloudflare_accounts`,
`plugins`, `audit_logs`, `user_settings`, `settings`, `rate_limits`, `backups`.

Retention: 20 backups per user, 200 automation runs, 90 days of audit, expired sessions and stale rate-limit windows —
applied by the cron tick and by `POST /api/admin/maintenance/cleanup`.

---

## 8. Repository layout

```
studio/
  api/
    migrations/0001_init.sql     schema
    src/
      index.ts                   Worker entry (fetch + scheduled)
      app.ts                     middleware, mounts, error handling, seeding
      lib/                       formats-data, generators, formats, validate, redact, crypto,
                                 cidr, x509, json-locate, diff, schema, automation, seed, db, auth, env
      routes/                    auth, studio, workspace, network, cloudflare, automations, admin
  web/
    index.html, vite.config.ts, tailwind.config.js
    public/_headers              CSP for the static assets
    src/
      App.tsx, main.tsx, i18n.ts, styles.css
      lib/                       api client, state provider, Monaco setup
      components/                ui primitives, field renderer, lazy editor
      pages/                     Login, Dashboard, Studio, Builder, Workbench, NetworkLab,
                                 Cloudflare, Connections, Automations, Templates, Settings
  scripts/smoke.mjs              the integration harness
  test/                          70 vitest tests
  wrangler.jsonc                 checked-in config (placeholder ids, comments)
```

---

## 9. Testing

| Layer | How | Count |
| --- | --- | --- |
| Unit | `npm run studio:test` (vitest, no mocks) | 70 tests across formats, generators, CIDR, validation/redaction/crypto, X.509, cron/HMAC/conditions/actions, builder schemas, diff, JSON locator |
| Integration | `npm run studio:smoke` against a live Worker | 47 assertions: auth, CSRF, all engine endpoints, workspace + versions + restore, profiles and redaction, backups, signed/unsigned webhooks, run logs, network maths, TLS refusal, Cloudflare guards, dashboard, templates, audit, export |
| CI | `.github/workflows/studio.yml` | typecheck → unit → build → dry-run bundle → `wrangler dev` + smoke → deploy → live verification |

The unit tests were written against the implementation, and several of them found real bugs that were then fixed in the
source (JSON line numbers, `TLSv1` matching `TLSv1.2`, quoted `"password": "…"` keys, port range defaults for `port`
fields, IPv6 unique-local detection). That is the point of having them.

## 10. Deliberate limits

* **TLS inspection is offline.** Workers cannot read a peer certificate, so the inspector parses the PEM you paste.
  The UI says so; the API never pretends to connect.
* **Cloudflare coverage is inventory + the operations people need + a guarded passthrough.** Workers/Pages deploy
  covers module uploads; richer flows belong in wrangler, and the passthrough exists so nothing is claimed that is not
  implemented.
* **Workers AI is optional.** Without the binding, `/api/explain` returns the deterministic offline analysis and the
  response says `source: "offline"`.
* **Plugins are declarative.** A plugin contributes rules and metadata (`manifest_json`); there is no code execution
  surface in the Worker.
* **No evasion tooling.** WireGuard/OpenVPN/SSH/proxy profiles are configuration management for your own infrastructure.
* **No APK/EXE.** The studio is a web application; the Android and Windows artefacts in this repository belong to the
  Zeus panel.

## 11. Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `first-run` page keeps appearing | the D1 database is empty: run `npm run studio:migrate` (remote) or `:local` |
| `needsSetup` returns true but setup says "already has an owner" | a user row exists; sign in instead |
| 401 on every write | the CSRF token is missing — the UI sends it automatically; a script must call `/api/auth/me` first |
| Cloudflare "token rejected" | the token lacks scopes, or `accountId` is missing while the token sees several accounts |
| `keySource: database` | set the `STUDIO_KEY` secret and redeploy to move token encryption off the database |
| AI explain falls back to offline | the `AI` binding is missing or the model call failed; the response's `note` says why |
| UI 404 after deploy | `web/dist` was not built before `wrangler deploy` — the deploy script does it for you |
