/**
 * Built-in content: the template marketplace and the two plugins that ship with the studio.
 *
 * Templates are inserted once per database (`seedDatabase`) and are marked `builtin = 1`, so user templates can share
 * the same table without ever colliding on slug.
 */

export type SeedTemplate = {
  slug: string;
  name: string;
  category: 'network' | 'cloudflare' | 'devops' | 'security' | 'data';
  format: string;
  description: string;
  tags: string[];
  body: string;
};

export const TEMPLATES: SeedTemplate[] = [
  {
    slug: 'nginx-https-reverse-proxy',
    name: 'NGINX — HTTPS reverse proxy',
    category: 'network',
    format: 'nginx',
    description: 'TLS termination, HTTP→HTTPS redirect, compression, security headers and a rate-limited API location.',
    tags: ['nginx', 'tls', 'reverse-proxy'],
    body: `# /etc/nginx/conf.d/app.conf
limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;

server {
    listen 80;
    server_name app.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    http2 on;
    server_name app.example.com;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-CHACHA20-POLY1305;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_stapling on;
    ssl_stapling_verify on;

    server_tokens off;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Content-Security-Policy "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'" always;

    client_max_body_size 8m;
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    location /api/ {
        limit_req zone=api burst=20 nodelay;
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
    }
}
`,
  },
  {
    slug: 'caddy-auto-tls',
    name: 'Caddy — automatic HTTPS',
    category: 'network',
    format: 'caddy',
    description: 'A two-site Caddyfile with automatic certificates, compression and reverse proxying.',
    tags: ['caddy', 'tls', 'reverse-proxy'],
    body: `{
    email admin@example.com
    admin off
}

app.example.com {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options nosniff
        -Server
    }
    reverse_proxy 127.0.0.1:8080 {
        health_uri /health
        health_interval 15s
        header_up X-Real-IP {remote_host}
    }
    log {
        output file /var/log/caddy/app.log
        format json
    }
}

api.example.com {
    reverse_proxy 127.0.0.1:9000
}
`,
  },
  {
    slug: 'wireguard-server',
    name: 'WireGuard — server configuration',
    category: 'network',
    format: 'data',
    description: 'A documented WireGuard server template. Peer keys are placeholders on purpose: never commit them.',
    tags: ['wireguard', 'vpn'],
    body: `[Interface]
Address = 10.66.66.1/24
ListenPort = 51820
PrivateKey = <SERVER_PRIVATE_KEY>
MTU = 1420
# keeps DNS inside the tunnel
PostUp = iptables -t nat -A POSTROUTING -o eth0 -j MASQUERADE
PostDown = iptables -t nat -D POSTROUTING -o eth0 -j MASQUERADE

[Peer]
# laptop
PublicKey = <PEER_PUBLIC_KEY>
PresharedKey = <PRESHARED_KEY>
AllowedIPs = 10.66.66.2/32
PersistentKeepalive = 25
`,
  },
  {
    slug: 'cloudflare-worker-d1',
    name: 'Cloudflare Worker + D1 + KV',
    category: 'cloudflare',
    format: 'json',
    description: 'A wrangler configuration with a Worker, a D1 binding, KV, R2, observability and two environments.',
    tags: ['cloudflare', 'wrangler', 'd1'],
    body: `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "edge-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-01-01",
  "observability": { "enabled": true },
  "vars": { "ENVIRONMENT": "production" },
  "d1_databases": [
    { "binding": "DB", "database_name": "edge-api-db", "database_id": "00000000-0000-0000-0000-000000000000" }
  ],
  "kv_namespaces": [{ "binding": "CACHE", "id": "0000000000000000000000000000000000" }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "edge-api-files" }],
  "routes": [{ "pattern": "api.example.com/*", "zone_name": "example.com" }]
}
`,
  },
  {
    slug: 'cloudflare-cache-rules',
    name: 'Cloudflare — cache rules',
    category: 'cloudflare',
    format: 'matrix',
    description: 'Cache rules for static assets, HTML and API responses, with the bypass that usually gets forgotten.',
    tags: ['cloudflare', 'cache', 'performance'],
    body: `# Cache rules — order matters, first match wins
1. URL path equals "/api/*"          → bypass cache, cache-control: no-store
2. URL path matches "*.{css,js,woff2}" → cache everything, edge TTL 30 days, browser TTL 1 year
3. URL path matches "*.{png,jpg,svg}" → cache everything, edge TTL 7 days
4. hostname equals "www.example.com"  → cache HTML for 5 minutes, tiered cache on
5. everything else                    → standard caching, respect origin headers
`,
  },
  {
    slug: 'cloudflare-waf-ruleset',
    name: 'Cloudflare — WAF rules',
    category: 'security',
    format: 'json',
    description: 'A ruleset with rate limiting, a managed-rule skip and four explicit blocks.',
    tags: ['cloudflare', 'waf', 'security'],
    body: `{
  "name": "Production protection",
  "phase": "http_request_firewall_custom",
  "rules": [
    { "description": "block path traversal", "expression": "(http.request.uri.path contains \\"..\\")", "action": "block" },
    { "description": "challenge the login route", "expression": "(http.request.uri.path eq \\"/login\\" and cf.threat_score gt 10)", "action": "managed_challenge" },
    { "description": "block bad user agents", "expression": "(http.user_agent contains \\"sqlmap\\" or http.user_agent contains \\"nikto\\")", "action": "block" },
    { "description": "allow health checks", "expression": "(http.request.uri.path eq \\"/health\\")", "action": "skip", "action_parameters": { "ruleset": "current" } }
  ]
}
`,
  },
  {
    slug: 'cloudflare-zero-trust',
    name: 'Cloudflare Access — Zero Trust policy',
    category: 'security',
    format: 'json',
    description: 'An Access application with an email-domain allow rule and a service token for automation.',
    tags: ['cloudflare', 'access', 'zero-trust'],
    body: `{
  "name": "Internal admin",
  "domain": "admin.example.com",
  "type": "self_hosted",
  "session_duration": "8h",
  "policies": [
    {
      "name": "company email",
      "decision": "allow",
      "include": [{ "email_domain": { "domain": "example.com" } }],
      "require": [{ "country": ["FR", "DE"] }],
      "session_duration": "8h"
    },
    {
      "name": "ci service token",
      "decision": "non_identity",
      "include": [{ "service_token": { "token_id": "<TOKEN_ID>" } }]
    }
  ]
}
`,
  },
  {
    slug: 'compose-postgres-app',
    name: 'Docker Compose — app + Postgres',
    category: 'devops',
    format: 'compose',
    description: 'An app and a database with a healthcheck, a named volume and credentials from an env file.',
    tags: ['docker', 'compose', 'postgres'],
    body: `services:
  app:
    build: .
    image: ghcr.io/example/app:1.4.2
    restart: unless-stopped
    env_file: .env
    environment:
      DATABASE_URL: postgres://app:\${POSTGRES_PASSWORD}@db:5432/app
    ports:
      - "127.0.0.1:8080:8080"
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:8080/health"]
      interval: 15s
      timeout: 3s
      retries: 5
    deploy:
      resources:
        limits:
          cpus: "1.0"
          memory: 512M

  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: app
      POSTGRES_USER: app
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes:
      - db-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app -d app"]
      interval: 10s
      retries: 10

volumes:
  db-data:
`,
  },
  {
    slug: 'dockerfile-multistage',
    name: 'Dockerfile — multi-stage Node',
    category: 'devops',
    format: 'dockerfile',
    description: 'A pinned base, a build stage, a non-root runtime user and a healthcheck.',
    tags: ['docker', 'node', 'security'],
    body: `# syntax=docker/dockerfile:1.7
FROM node:22.11.0-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22.11.0-alpine AS runtime
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
WORKDIR /app
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/package.json ./package.json
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \\
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
`,
  },
  {
    slug: 'github-actions-deploy',
    name: 'GitHub Actions — test and deploy',
    category: 'devops',
    format: 'yaml',
    description: 'Lint, test, and deploy a Worker on push to main, with concurrency and a manual trigger.',
    tags: ['github', 'ci', 'cloudflare'],
    body: `name: deploy
on:
  push:
    branches: [main]
  workflow_dispatch:
concurrency:
  group: deploy-\${{ github.ref }}
  cancel-in-progress: true
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
  deploy:
    needs: test
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx wrangler deploy
        env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
`,
  },
  {
    slug: 'k8s-deployment-service',
    name: 'Kubernetes — Deployment + Service',
    category: 'devops',
    format: 'yaml',
    description: 'Two replicas, probes, resource limits, a locked-down security context and a ClusterIP service.',
    tags: ['kubernetes', 'deployment'],
    body: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: app
  labels: { app: app }
spec:
  replicas: 2
  selector:
    matchLabels: { app: app }
  template:
    metadata:
      labels: { app: app }
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        fsGroup: 10001
      containers:
        - name: app
          image: ghcr.io/example/app:1.4.2
          ports:
            - containerPort: 8080
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { cpu: 500m, memory: 512Mi }
          readinessProbe:
            httpGet: { path: /health, port: 8080 }
            initialDelaySeconds: 5
            periodSeconds: 10
          livenessProbe:
            httpGet: { path: /health, port: 8080 }
            initialDelaySeconds: 20
            periodSeconds: 20
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
---
apiVersion: v1
kind: Service
metadata:
  name: app
spec:
  type: ClusterIP
  selector: { app: app }
  ports:
    - port: 80
      targetPort: 8080
`,
  },
  {
    slug: 'dotenv-production',
    name: 'Environment file — production',
    category: 'data',
    format: 'env',
    description: 'A documented env template with empty secrets, so nothing real ends up in git.',
    tags: ['env', 'secrets'],
    body: `# production environment — copy to .env.production, never commit real values
NODE_ENV=production
PORT=8080
LOG_LEVEL=info
DATABASE_URL=
REDIS_URL=
CLOUDFLARE_API_TOKEN=
SESSION_SECRET=
ALLOWED_ORIGINS=https://app.example.com
`,
  },
];

export type PluginManifest = {
  slug: string;
  name: string;
  version: string;
  description: string;
  capabilities: string[];
  source: string;
};

export const PLUGINS: PluginManifest[] = [
  {
    slug: 'dns-propagation-watch',
    name: 'DNS propagation watch',
    version: '1.0.0',
    description: 'Queries five public resolvers for a record set and reports which ones disagree with the authority.',
    capabilities: ['dns:read'],
    source: 'builtin',
  },
  {
    slug: 'tls-expiry-audit',
    name: 'TLS expiry audit',
    version: '1.0.0',
    description: 'Connects to a list of hostnames, reads the certificate chain and flags anything expiring within 21 days.',
    capabilities: ['network:read'],
    source: 'builtin',
  },
];
