/**
 * Infrastructure generators: a small, typed input model in, a configuration file out.
 *
 * Every generator carries a `fields` description. The same description draws the visual form in the browser,
 * fills in defaults, and validates what the user typed — one source of truth for the form and the file.
 */

export type FieldType =
  | 'string'
  | 'text'
  | 'number'
  | 'port'
  | 'boolean'
  | 'enum'
  | 'list'
  | 'rows'
  | 'group';

export type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  default?: unknown;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  min?: number;
  max?: number;
  pattern?: string;
  /** for `rows` and `group` */
  fields?: FieldSpec[];
  /** for `list` */
  itemLabel?: string;
  /** show this field only when another one has a value */
  visibleWhen?: { key: string; equals?: unknown; truthy?: boolean };
};

export type Issue = { path: string; message: string; level: 'error' | 'warning' };

export type Generator = {
  id: string;
  label: string;
  group: 'infra' | 'cloudflare' | 'docs';
  language: string;
  description: string;
  fields: FieldSpec[];
  generate: (value: Record<string, any>) => string;
};

/* ------------------------------------------------------------------ helpers */

const text = (value: unknown, fallback = ''): string => (value === undefined || value === null ? fallback : String(value));
const num = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const flag = (value: unknown, fallback = false): boolean =>
  typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : fallback;
const rows = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value.filter(Boolean) : []);
const list = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((entry) => String(entry)).filter(Boolean) : text(value).split(',').map((entry) => entry.trim()).filter(Boolean);

/** Fill defaults, coerce types, and report what is wrong — used before every generate call. */
export function normalize(spec: FieldSpec[], input: Record<string, any>): { value: Record<string, any>; issues: Issue[] } {
  const value: Record<string, any> = {};
  const issues: Issue[] = [];
  for (const field of spec) {
    const raw = input?.[field.key];
    if (field.visibleWhen) {
      const other = input?.[field.visibleWhen.key];
      const visible = field.visibleWhen.truthy ? Boolean(other) : other === field.visibleWhen.equals;
      if (!visible) continue;
    }
    if (field.type === 'group') {
      const nested = normalize(field.fields ?? [], (raw ?? {}) as Record<string, any>);
      value[field.key] = nested.value;
      issues.push(...nested.issues.map((issue) => ({ ...issue, path: `${field.key}.${issue.path}` })));
      continue;
    }
    if (field.type === 'rows') {
      const entries = rows(raw);
      value[field.key] = entries.map((entry) => normalize(field.fields ?? [], entry).value);
      if (entries.length === 0 && field.required) issues.push({ path: field.key, message: 'at least one row is required', level: 'error' });
      continue;
    }
    if (raw === undefined || raw === null || raw === '') {
      if (field.default !== undefined) value[field.key] = field.default;
      else if (field.required) issues.push({ path: field.key, message: `${field.label} is required`, level: 'error' });
      continue;
    }
    switch (field.type) {
      case 'number':
      case 'port': {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          issues.push({ path: field.key, message: `${field.label} must be a number`, level: 'error' });
          break;
        }
        // a port is 1..65535 even when the field spec forgot to say so
        const min = field.min ?? (field.type === 'port' ? 1 : undefined);
        const max = field.max ?? (field.type === 'port' ? 65535 : undefined);
        if (min !== undefined && parsed < min) issues.push({ path: field.key, message: `${field.label} must be ≥ ${min}`, level: 'error' });
        if (max !== undefined && parsed > max) issues.push({ path: field.key, message: `${field.label} must be ≤ ${max}`, level: 'error' });
        value[field.key] = parsed;
        break;
      }
      case 'boolean':
        value[field.key] = flag(raw, Boolean(field.default));
        break;
      case 'enum': {
        const allowed = (field.options ?? []).map((option) => option.value);
        if (allowed.length > 0 && !allowed.includes(String(raw))) {
          issues.push({ path: field.key, message: `${field.label} must be one of: ${allowed.join(', ')}`, level: 'error' });
        }
        value[field.key] = String(raw);
        break;
      }
      case 'list':
        value[field.key] = list(raw);
        break;
      default: {
        const stringValue = String(raw);
        if (field.pattern && !new RegExp(field.pattern).test(stringValue)) {
          issues.push({ path: field.key, message: `${field.label} does not look right`, level: 'error' });
        }
        value[field.key] = stringValue;
      }
    }
  }
  return { value, issues };
}

/* ------------------------------------------------------------------ nginx / apache / caddy */

const nginxGenerator: Generator = {
  id: 'nginx',
  label: 'NGINX — reverse proxy',
  group: 'infra',
  language: 'nginx',
  description: 'A TLS-terminating reverse proxy with WebSocket support, an upstream pool and sane headers.',
  fields: [
    { key: 'serverName', label: 'Domain', type: 'string', required: true, default: 'app.example.com', placeholder: 'app.example.com' },
    { key: 'listen', label: 'Port', type: 'port', default: 443, min: 1, max: 65535 },
    { key: 'ssl', label: 'TLS', type: 'boolean', default: true },
    { key: 'certificate', label: 'Certificate path', type: 'string', default: '/etc/letsencrypt/live/app.example.com/fullchain.pem', visibleWhen: { key: 'ssl', truthy: true } },
    { key: 'certificateKey', label: 'Key path', type: 'string', default: '/etc/letsencrypt/live/app.example.com/privkey.pem', visibleWhen: { key: 'ssl', truthy: true } },
    { key: 'upstreamName', label: 'Upstream name', type: 'string', default: 'app_backend' },
    {
      key: 'upstreams',
      label: 'Upstream servers',
      type: 'rows',
      default: [{ address: '127.0.0.1:8080', weight: 1 }],
      fields: [
        { key: 'address', label: 'host:port', type: 'string', required: true },
        { key: 'weight', label: 'Weight', type: 'number', default: 1 },
      ],
    },
    { key: 'balance', label: 'Balancing', type: 'enum', default: 'least_conn', options: [
      { value: 'round_robin', label: 'round robin' },
      { value: 'least_conn', label: 'least connections' },
      { value: 'ip_hash', label: 'sticky by IP' },
    ] },
    { key: 'websocket', label: 'WebSocket upgrade', type: 'boolean', default: true },
    { key: 'clientMaxBodyMb', label: 'Max body (MB)', type: 'number', default: 25, min: 1, max: 1024 },
    { key: 'gzip', label: 'gzip', type: 'boolean', default: true },
    {
      key: 'routes',
      label: 'Locations',
      type: 'rows',
      default: [{ path: '/', proxyPass: 'http://app_backend' }],
      fields: [
        { key: 'path', label: 'path', type: 'string', required: true },
        { key: 'proxyPass', label: 'proxy_pass', type: 'string', required: true },
        { key: 'cacheSeconds', label: 'Cache (s, 0 = off)', type: 'number', default: 0 },
      ],
    },
    { key: 'securityHeaders', label: 'Security headers', type: 'boolean', default: true },
  ],
  generate: (value) => {
    const upstreams = (rows(value.upstreams).length ? rows(value.upstreams) : [{ address: '127.0.0.1:8080' }])
      .map((entry) => `    server ${text(entry.address, '127.0.0.1:8080')}${num(entry.weight, 1) !== 1 ? ` weight=${num(entry.weight, 1)}` : ''};`)
      .join('\n');
    const balance = value.balance === 'round_robin' ? '' : `    least_conn;\n`.replace('least_conn', value.balance === 'ip_hash' ? 'ip_hash' : 'least_conn');
    const tls = flag(value.ssl, true);
    const listen = tls ? `${num(value.listen, 443)} ssl http2` : String(num(value.listen, 80));
    const locations = (rows(value.routes).length ? rows(value.routes) : [{ path: '/', proxyPass: `http://${text(value.upstreamName, 'app_backend')}` }])
      .map((route) => {
        const cache = num(route.cacheSeconds, 0);
        return [
          `    location ${text(route.path, '/')} {`,
          `        proxy_pass ${text(route.proxyPass, `http://${text(value.upstreamName, 'app_backend')}`)};`,
          '        proxy_set_header Host $host;',
          '        proxy_set_header X-Real-IP $remote_addr;',
          '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
          '        proxy_set_header X-Forwarded-Proto $scheme;',
          flag(value.websocket, true)
            ? '        proxy_http_version 1.1;\n        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection $connection_upgrade;'
            : '',
          cache > 0 ? `        proxy_cache_valid 200 ${cache}s;` : '',
          '    }',
        ]
          .filter(Boolean)
          .join('\n');
      })
      .join('\n\n');

    return [
      '# generated by AMIN CONFIG STUDIO',
      'map $http_upgrade $connection_upgrade {',
      '    default upgrade;',
      "    ''      close;",
      '}',
      '',
      'upstream ' + text(value.upstreamName, 'app_backend') + ' {',
      balance.trimEnd(),
      upstreams,
      '}',
      '',
      'server {',
      `    listen ${listen};`,
      tls ? '    listen [::]:443 ssl http2;' : '    listen [::]:80;',
      `    server_name ${text(value.serverName, 'app.example.com')};`,
      tls ? `    ssl_certificate ${text(value.certificate, '/etc/ssl/fullchain.pem')};\n    ssl_certificate_key ${text(value.certificateKey, '/etc/ssl/privkey.pem')};\n    ssl_protocols TLSv1.2 TLSv1.3;\n    ssl_prefer_server_ciphers off;` : '',
      `    client_max_body_size ${num(value.clientMaxBodyMb, 25)}m;`,
      flag(value.gzip, true) ? '    gzip on;\n    gzip_types text/css application/javascript application/json image/svg+xml;' : '',
      flag(value.securityHeaders, true)
        ? [
            '    add_header X-Content-Type-Options nosniff always;',
            '    add_header X-Frame-Options SAMEORIGIN always;',
            '    add_header Referrer-Policy no-referrer-when-downgrade always;',
            '    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;',
          ].join('\n')
        : '',
      '',
      locations,
      '}',
      '',
    ]
      .filter((line) => line !== '')
      .concat('')
      .join('\n');
  },
};

const caddyGenerator: Generator = {
  id: 'caddy',
  label: 'Caddy — automatic HTTPS',
  group: 'infra',
  language: 'caddy',
  description: 'A Caddyfile where certificates are issued automatically; one line per upstream.',
  fields: [
    { key: 'site', label: 'Domain', type: 'string', required: true, default: 'app.example.com' },
    { key: 'upstreams', label: 'Upstreams', type: 'list', default: ['127.0.0.1:8080'], help: 'host:port, comma separated' },
    { key: 'encode', label: 'Compression', type: 'enum', default: 'zstd gzip', options: [
      { value: 'zstd gzip', label: 'zstd + gzip' },
      { value: 'gzip', label: 'gzip' },
      { value: '', label: 'off' },
    ] },
    { key: 'websocket', label: 'WebSocket', type: 'boolean', default: true },
    { key: 'hsts', label: 'HSTS header', type: 'boolean', default: true },
    { key: 'staticRoot', label: 'Serve files from', type: 'string', default: '', placeholder: '/var/www (optional)' },
  ],
  generate: (value) => {
    const upstreams = list(value.upstreams);
    const lines = [`${text(value.site, 'app.example.com')} {`];
    if (value.encode) lines.push(`    encode ${text(value.encode, 'zstd gzip')}`);
    if (upstreams.length > 0) {
      lines.push('    reverse_proxy ' + upstreams.join(' '));
    } else if (value.staticRoot) {
      lines.push(`    root * ${text(value.staticRoot)}`);
      lines.push('    file_server');
    }
    if (flag(value.hsts, true)) lines.push('    header Strict-Transport-Security "max-age=31536000; includeSubDomains"');
    lines.push('    header X-Content-Type-Options nosniff');
    lines.push('}');
    return `${lines.join('\n')}\n`;
  },
};

const apacheGenerator: Generator = {
  id: 'apache',
  label: 'Apache — virtual host',
  group: 'infra',
  language: 'apache',
  description: 'A VirtualHost with mod_proxy and optional TLS.',
  fields: [
    { key: 'serverName', label: 'Domain', type: 'string', required: true, default: 'app.example.com' },
    { key: 'documentRoot', label: 'DocumentRoot', type: 'string', default: '/var/www/html' },
    { key: 'proxyTarget', label: 'Proxy to', type: 'string', default: 'http://127.0.0.1:8080' },
    { key: 'ssl', label: 'TLS', type: 'boolean', default: true },
    { key: 'certificate', label: 'CertificateFile', type: 'string', default: '/etc/ssl/certs/app.crt', visibleWhen: { key: 'ssl', truthy: true } },
    { key: 'certificateKey', label: 'CertificateKeyFile', type: 'string', default: '/etc/ssl/private/app.key', visibleWhen: { key: 'ssl', truthy: true } },
  ],
  generate: (value) => {
    const tls = flag(value.ssl, true);
    return [
      '# generated by AMIN CONFIG STUDIO',
      tls ? '<VirtualHost *:443>' : '<VirtualHost *:80>',
      `    ServerName ${text(value.serverName, 'app.example.com')}`,
      `    DocumentRoot ${text(value.documentRoot, '/var/www/html')}`,
      '',
      '    ProxyPreserveHost On',
      `    ProxyPass / ${text(value.proxyTarget, 'http://127.0.0.1:8080')}`,
      `    ProxyPassReverse / ${text(value.proxyTarget, 'http://127.0.0.1:8080')}`,
      '',
      '    Header always set X-Content-Type-Options "nosniff"',
      tls ? '    Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"' : '',
      tls ? `    SSLEngine on\n    SSLCertificateFile ${text(value.certificate, '/etc/ssl/certs/app.crt')}\n    SSLCertificateKeyFile ${text(value.certificateKey, '/etc/ssl/private/app.key')}` : '',
      '',
      '    ErrorLog ${APACHE_LOG_DIR}/error.log',
      '    CustomLog ${APACHE_LOG_DIR}/access.log combined',
      '</VirtualHost>',
      '',
    ]
      .filter((line) => line !== '')
      .join('\n') + '\n';
  },
};

/* ------------------------------------------------------------------ containers / kubernetes */

const composeGenerator: Generator = {
  id: 'compose',
  label: 'Docker Compose',
  group: 'infra',
  language: 'yaml',
  description: 'A compose file with a web service, a database, health checks and named volumes.',
  fields: [
    { key: 'projectName', label: 'Project', type: 'string', default: 'app' },
    { key: 'webImage', label: 'Web image', type: 'string', default: 'nginx:1.27-alpine' },
    { key: 'webPort', label: 'Published port', type: 'port', default: 8080 },
    { key: 'appImage', label: 'App image', type: 'string', default: 'node:22-alpine' },
    { key: 'appCommand', label: 'App command', type: 'string', default: 'node server.js' },
    { key: 'database', label: 'Database', type: 'enum', default: 'postgres', options: [
      { value: 'postgres', label: 'PostgreSQL 16' },
      { value: 'none', label: 'none' },
    ] },
    { key: 'env', label: 'Environment', type: 'rows', default: [{ key: 'NODE_ENV', value: 'production' }], fields: [
      { key: 'key', label: 'Name', type: 'string', required: true },
      { key: 'value', label: 'Value', type: 'string' },
    ] },
  ],
  generate: (value) => {
    const project = text(value.projectName, 'app');
    const env = rows(value.env).map((entry) => `      ${text(entry.key)}: "${text(entry.value)}"`);
    const withDb = value.database === 'postgres';
    const lines = [
      `name: ${project}`,
      'services:',
      '  web:',
      `    image: ${text(value.webImage, 'nginx:1.27-alpine')}`,
      '    restart: unless-stopped',
      '    ports:',
      `      - "${num(value.webPort, 8080)}:80"`,
      '    depends_on:',
      '      app:',
      '        condition: service_healthy',
      '    healthcheck:',
      '      test: ["CMD", "wget", "-qO-", "http://localhost/"]',
      '      interval: 30s',
      '      timeout: 5s',
      '      retries: 3',
      '',
      '  app:',
      `    image: ${text(value.appImage, 'node:22-alpine')}`,
      `    command: ${text(value.appCommand, 'node server.js')}`,
      '    restart: unless-stopped',
      '    environment:',
      ...(env.length ? env : ['      NODE_ENV: "production"']),
      '    healthcheck:',
      '      test: ["CMD", "node", "-e", "fetch(\'http://127.0.0.1:3000/health\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]',
      '      interval: 30s',
      '      timeout: 5s',
      '      retries: 3',
    ];
    if (withDb) {
      lines.push(
        '',
        '  db:',
        '    image: postgres:16-alpine',
        '    restart: unless-stopped',
        '    environment:',
        '      POSTGRES_PASSWORD: "change-me"',
        '      POSTGRES_DB: "' + project + '"',
        '    volumes:',
        '      - db-data:/var/lib/postgresql/data',
        '    healthcheck:',
        '      test: ["CMD-SHELL", "pg_isready -U postgres"]',
        '      interval: 10s',
        '      retries: 5',
        '',
        'volumes:',
        '  db-data:',
      );
    }
    return lines.join('\n') + '\n';
  },
};

const dockerfileGenerator: Generator = {
  id: 'dockerfile',
  label: 'Dockerfile',
  group: 'infra',
  language: 'dockerfile',
  description: 'A multi-stage build for a Node application, running as a non-root user.',
  fields: [
    { key: 'base', label: 'Base image', type: 'string', default: 'node:22-alpine' },
    { key: 'workdir', label: 'Working directory', type: 'string', default: '/app' },
    { key: 'installCommand', label: 'Install command', type: 'string', default: 'npm ci --omit=dev' },
    { key: 'buildCommand', label: 'Build command', type: 'string', default: '' },
    { key: 'startCommand', label: 'Start command', type: 'string', default: 'node server.js' },
    { key: 'port', label: 'Exposed port', type: 'port', default: 3000 },
  ],
  generate: (value) => {
    const workdir = text(value.workdir, '/app');
    const lines = [
      '# syntax=docker/dockerfile:1',
      `FROM ${text(value.base, 'node:22-alpine')} AS base`,
      `WORKDIR ${workdir}`,
      'ENV NODE_ENV=production',
      '',
      'COPY package*.json ./',
      `RUN ${text(value.installCommand, 'npm ci --omit=dev')}`,
      'COPY . .',
    ];
    if (value.buildCommand) lines.push(`RUN ${text(value.buildCommand)}`);
    lines.push(
      '',
      `EXPOSE ${num(value.port, 3000)}`,
      'USER node',
      `CMD ["sh", "-c", "${text(value.startCommand, 'node server.js').replace(/"/g, '\\"')}"]`,
      '',
    );
    return lines.join('\n');
  },
};

const k8sGenerator: Generator = {
  id: 'k8s',
  label: 'Kubernetes — Deployment + Service',
  group: 'infra',
  language: 'yaml',
  description: 'Deployment with probes and resource limits, plus a Service.',
  fields: [
    { key: 'name', label: 'Name', type: 'string', required: true, default: 'app' },
    { key: 'image', label: 'Image', type: 'string', required: true, default: 'ghcr.io/example/app:1.0.0' },
    { key: 'replicas', label: 'Replicas', type: 'number', default: 2, min: 1, max: 50 },
    { key: 'port', label: 'Container port', type: 'port', default: 3000 },
    { key: 'serviceType', label: 'Service type', type: 'enum', default: 'ClusterIP', options: [
      { value: 'ClusterIP', label: 'ClusterIP' },
      { value: 'LoadBalancer', label: 'LoadBalancer' },
      { value: 'NodePort', label: 'NodePort' },
    ] },
    { key: 'cpu', label: 'CPU limit', type: 'string', default: '500m' },
    { key: 'memory', label: 'Memory limit', type: 'string', default: '512Mi' },
    { key: 'healthPath', label: 'Health path', type: 'string', default: '/health' },
  ],
  generate: (value) => {
    const name = text(value.name, 'app');
    const port = num(value.port, 3000);
    return [
      '# generated by AMIN CONFIG STUDIO',
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      `  name: ${name}`,
      '  labels:',
      `    app: ${name}`,
      'spec:',
      `  replicas: ${num(value.replicas, 2)}`,
      '  selector:',
      '    matchLabels:',
      `      app: ${name}`,
      '  template:',
      '    metadata:',
      '      labels:',
      `        app: ${name}`,
      '    spec:',
      '      securityContext:',
      '        runAsNonRoot: true',
      '      containers:',
      `        - name: ${name}`,
      `          image: ${text(value.image, 'ghcr.io/example/app:1.0.0')}`,
      '          ports:',
      `            - containerPort: ${port}`,
      '          readinessProbe:',
      '            httpGet:',
      `              path: ${text(value.healthPath, '/health')}`,
      `              port: ${port}`,
      '            initialDelaySeconds: 5',
      '            periodSeconds: 10',
      '          livenessProbe:',
      '            httpGet:',
      `              path: ${text(value.healthPath, '/health')}`,
      `              port: ${port}`,
      '            initialDelaySeconds: 20',
      '            periodSeconds: 20',
      '          resources:',
      '            limits:',
      `              cpu: ${text(value.cpu, '500m')}`,
      `              memory: ${text(value.memory, '512Mi')}`,
      '            requests:',
      `              cpu: ${text(value.cpu, '500m')}`,
      `              memory: ${text(value.memory, '512Mi')}`,
      '---',
      'apiVersion: v1',
      'kind: Service',
      'metadata:',
      `  name: ${name}`,
      'spec:',
      `  type: ${text(value.serviceType, 'ClusterIP')}`,
      '  selector:',
      `    app: ${name}`,
      '  ports:',
      '    - port: 80',
      `      targetPort: ${port}`,
      '',
    ].join('\n');
  },
};

/* ------------------------------------------------------------------ CI / automation */

const githubActionsGenerator: Generator = {
  id: 'github-actions',
  label: 'GitHub Actions',
  group: 'infra',
  language: 'yaml',
  description: 'A workflow that installs, tests, builds and (optionally) deploys.',
  fields: [
    { key: 'name', label: 'Workflow name', type: 'string', default: 'CI' },
    { key: 'node', label: 'Node version', type: 'string', default: '22' },
    { key: 'install', label: 'Install', type: 'string', default: 'npm ci' },
    { key: 'test', label: 'Test', type: 'string', default: 'npm test' },
    { key: 'build', label: 'Build', type: 'string', default: 'npm run build' },
    { key: 'deploy', label: 'Deploy command', type: 'string', default: '' },
    { key: 'branches', label: 'Branches', type: 'list', default: ['Main'] },
  ],
  generate: (value) => {
    const branches = list(value.branches);
    const lines = [
      `name: ${text(value.name, 'CI')}`,
      '',
      'on:',
      '  push:',
      '    branches: [' + (branches.length ? branches.join(', ') : 'Main') + ']',
      '  pull_request:',
      '',
      'permissions:',
      '  contents: read',
      '',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 15',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - uses: actions/setup-node@v4',
      '        with:',
      `          node-version: '${text(value.node, '22')}'`,
      '          cache: npm',
      `      - run: ${text(value.install, 'npm ci')}`,
      `      - run: ${text(value.test, 'npm test')}`,
    ];
    if (value.build) lines.push(`      - run: ${text(value.build)}`);
    if (value.deploy) {
      lines.push(
        '      - name: Deploy',
        '        env:',
        '          DEPLOY_SECRET: ${{ secrets.DEPLOY_SECRET }}',
        `        run: ${text(value.deploy)}`,
      );
    }
    return lines.join('\n') + '\n';
  },
};

const gitlabCiGenerator: Generator = {
  id: 'gitlab-ci',
  label: 'GitLab CI',
  group: 'infra',
  language: 'yaml',
  description: 'Stages with cache and artifacts.',
  fields: [
    { key: 'image', label: 'Image', type: 'string', default: 'node:22-alpine' },
    { key: 'install', label: 'Install', type: 'string', default: 'npm ci' },
    { key: 'test', label: 'Test', type: 'string', default: 'npm test' },
    { key: 'build', label: 'Build', type: 'string', default: 'npm run build' },
  ],
  generate: (value) =>
    [
      'stages: [install, test, build]',
      '',
      'default:',
      `  image: ${text(value.image, 'node:22-alpine')}`,
      '  cache:',
      '    key: "$CI_COMMIT_REF_SLUG"',
      '    paths: [node_modules/]',
      '',
      'install:',
      '  stage: install',
      `  script: [${JSON.stringify(text(value.install, 'npm ci'))}]`,
      '',
      'test:',
      '  stage: test',
      `  script: [${JSON.stringify(text(value.test, 'npm test'))}]`,
      '',
      'build:',
      '  stage: build',
      `  script: [${JSON.stringify(text(value.build, 'npm run build'))}]`,
      '  artifacts:',
      '    paths: [dist/]',
      '    expire_in: 1 week',
      '',
    ].join('\n'),
};

/* ------------------------------------------------------------------ Cloudflare */

const wranglerGenerator: Generator = {
  id: 'wrangler',
  label: 'Cloudflare — wrangler.jsonc',
  group: 'cloudflare',
  language: 'json',
  description: 'The configuration a Worker actually deploys from: bindings, vars and observability.',
  fields: [
    { key: 'name', label: 'Worker name', type: 'string', required: true, default: 'my-worker' },
    { key: 'main', label: 'Entry', type: 'string', default: 'src/index.ts' },
    { key: 'compatibilityDate', label: 'Compatibility date', type: 'string', default: '2025-09-01' },
    { key: 'nodeCompat', label: 'nodejs_compat', type: 'boolean', default: false },
    { key: 'observability', label: 'Observability', type: 'boolean', default: true },
    { key: 'd1', label: 'D1 databases', type: 'rows', default: [], fields: [
      { key: 'binding', label: 'Binding', type: 'string', default: 'DB' },
      { key: 'databaseName', label: 'Database name', type: 'string', required: true },
    ] },
    { key: 'kv', label: 'KV namespaces', type: 'rows', default: [], fields: [
      { key: 'binding', label: 'Binding', type: 'string', default: 'CACHE' },
      { key: 'id', label: 'Namespace id', type: 'string' },
    ] },
    { key: 'r2', label: 'R2 buckets', type: 'rows', default: [], fields: [
      { key: 'binding', label: 'Binding', type: 'string', default: 'FILES' },
      { key: 'bucketName', label: 'Bucket', type: 'string' },
    ] },
    { key: 'vars', label: 'Variables', type: 'rows', default: [], fields: [
      { key: 'key', label: 'Name', type: 'string' },
      { key: 'value', label: 'Value', type: 'string' },
    ] },
  ],
  generate: (value) => {
    const config: Record<string, unknown> = {
      name: text(value.name, 'my-worker'),
      main: text(value.main, 'src/index.ts'),
      compatibility_date: text(value.compatibilityDate, '2025-09-01'),
    };
    if (flag(value.nodeCompat)) config.compatibility_flags = ['nodejs_compat'];
    if (flag(value.observability, true)) config.observability = { enabled: true };
    const d1 = rows(value.d1).filter((entry) => entry.databaseName);
    if (d1.length > 0) {
      config.d1_databases = d1.map((entry) => ({ binding: text(entry.binding, 'DB'), database_name: text(entry.databaseName), database_id: '00000000-0000-0000-0000-000000000000' }));
    }
    const kv = rows(value.kv).filter((entry) => entry.id);
    if (kv.length > 0) config.kv_namespaces = kv.map((entry) => ({ binding: text(entry.binding, 'CACHE'), id: text(entry.id) }));
    const r2 = rows(value.r2).filter((entry) => entry.bucketName);
    if (r2.length > 0) config.r2_buckets = r2.map((entry) => ({ binding: text(entry.binding, 'FILES'), bucket_name: text(entry.bucketName) }));
    const vars = rows(value.vars).filter((entry) => entry.key);
    if (vars.length > 0) config.vars = Object.fromEntries(vars.map((entry) => [text(entry.key), text(entry.value)]));
    return `// generated by AMIN CONFIG STUDIO\n${JSON.stringify(config, null, 2)}\n`;
  },
};

const dnsGenerator: Generator = {
  id: 'dns',
  label: 'Cloudflare DNS — zone records',
  group: 'cloudflare',
  language: 'plaintext',
  description: 'BIND zone file plus the JSON body the Cloudflare API expects, for the same records.',
  fields: [
    { key: 'zone', label: 'Zone', type: 'string', required: true, default: 'example.com' },
    { key: 'ttl', label: 'Default TTL', type: 'number', default: 300, min: 60 },
    {
      key: 'records',
      label: 'Records',
      type: 'rows',
      default: [
        { type: 'A', name: '@', content: '192.0.2.10' },
        { type: 'CNAME', name: 'www', content: 'example.com' },
      ],
      fields: [
        { key: 'type', label: 'Type', type: 'enum', default: 'A', options: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'NS', 'CAA'].map((entry) => ({ value: entry, label: entry })) },
        { key: 'name', label: 'Name', type: 'string', required: true, default: '@' },
        { key: 'content', label: 'Content', type: 'string', required: true },
        { key: 'ttl', label: 'TTL', type: 'number', default: 300 },
        { key: 'proxied', label: 'Proxied', type: 'boolean', default: false },
        { key: 'priority', label: 'Priority (MX/SRV)', type: 'number', default: 0 },
      ],
    },
  ],
  generate: (value) => {
    const zone = text(value.zone, 'example.com');
    const records = rows(value.records);
    const bind = records
      .map((record) => {
        const name = text(record.name, '@');
        const ttl = num(record.ttl, num(value.ttl, 300));
        const priority = num(record.priority, 0);
        const prefix = record.type === 'MX' || record.type === 'SRV' ? `${priority} ` : '';
        return `${name}\t${ttl}\tIN\t${text(record.type, 'A')}\t${prefix}${text(record.content)}`;
      })
      .join('\n');
    const api = records.map((record) => ({
      type: text(record.type, 'A'),
      name: text(record.name, '@') === '@' ? zone : `${text(record.name)}.${zone}`,
      content: text(record.content),
      ttl: num(record.ttl, num(value.ttl, 300)),
      proxied: flag(record.proxied),
    }));
    return `; zone file for ${zone}\n$TTL ${num(value.ttl, 300)}\n${bind}\n\n; Cloudflare API — POST /zones/{zone_id}/dns_records\n${JSON.stringify(api, null, 2)}\n`;
  },
};

const wafGenerator: Generator = {
  id: 'waf',
  label: 'Cloudflare WAF — custom rules',
  group: 'cloudflare',
  language: 'json',
  description: 'Rules in the shape of the Rulesets API: expression, action and description.',
  fields: [
    { key: 'phase', label: 'Phase', type: 'enum', default: 'http_request_firewall_custom', options: [
      { value: 'http_request_firewall_custom', label: 'WAF custom rules' },
      { value: 'http_request_ratelimit', label: 'Rate limiting' },
      { value: 'http_request_cache_settings', label: 'Cache' },
    ] },
    {
      key: 'rules',
      label: 'Rules',
      type: 'rows',
      default: [{ description: 'block known bad user agents', expression: '(http.user_agent contains "sqlmap")', action: 'block' }],
      fields: [
        { key: 'description', label: 'Description', type: 'string', required: true },
        { key: 'expression', label: 'Expression', type: 'text', required: true, help: 'Cloudflare filter syntax' },
        { key: 'action', label: 'Action', type: 'enum', default: 'block', options: ['block', 'managed_challenge', 'js_challenge', 'log', 'skip'].map((entry) => ({ value: entry, label: entry })) },
      ],
    },
  ],
  generate: (value) => `// Rulesets API body — phase ${text(value.phase, 'http_request_firewall_custom')}\n${JSON.stringify(
    {
      rules: rows(value.rules).map((rule, index) => ({
        description: text(rule.description),
        expression: text(rule.expression),
        action: text(rule.action, 'block'),
        enabled: true,
        position: { index },
      })),
    },
    null,
    2,
  )}\n`,
};

const accessGenerator: Generator = {
  id: 'access',
  label: 'Cloudflare Access — policy',
  group: 'cloudflare',
  language: 'json',
  description: 'An Access application with one allow rule and a session duration.',
  fields: [
    { key: 'appName', label: 'Application name', type: 'string', required: true, default: 'internal app' },
    { key: 'domain', label: 'Domain', type: 'string', required: true, default: 'app.example.com' },
    { key: 'emails', label: 'Allowed emails', type: 'list', default: ['you@example.com'] },
    { key: 'sessionHours', label: 'Session (hours)', type: 'number', default: 8, min: 1, max: 720 },
  ],
  generate: (value) =>
    `// Cloudflare Access — POST /accounts/{account_id}/access/apps\n${JSON.stringify(
      {
        name: text(value.appName, 'internal app'),
        domain: text(value.domain, 'app.example.com'),
        type: 'self_hosted',
        session_duration: `${num(value.sessionHours, 8)}h`,
        allowed_idps: [],
        policies: [
          {
            name: 'allow the listed people',
            decision: 'allow',
            include: list(value.emails).map((email) => ({ email: { email } })),
          },
        ],
      },
      null,
      2,
    )}\n`,
};

const sqlGenerator: Generator = {
  id: 'sql',
  label: 'SQL — D1 schema',
  group: 'cloudflare',
  language: 'sql',
  description: 'CREATE TABLE statements with indexes, from a table description. D1 runs them as they are.',
  fields: [
    {
      key: 'tables',
      label: 'Tables',
      type: 'rows',
      default: [
        {
          name: 'items',
          columns: [
            { name: 'id', type: 'INTEGER', primary: true },
            { name: 'title', type: 'TEXT', notNull: true },
            { name: 'created_at', type: 'INTEGER', notNull: true },
          ],
        },
      ],
      fields: [
        { key: 'name', label: 'Table', type: 'string', required: true, pattern: '^[a-z][a-z0-9_]*$' },
        {
          key: 'columns',
          label: 'Columns',
          type: 'rows',
          default: [{ name: 'id', type: 'INTEGER', primary: true }],
          fields: [
            { key: 'name', label: 'Column', type: 'string', required: true },
            { key: 'type', label: 'Type', type: 'enum', default: 'TEXT', options: ['INTEGER', 'TEXT', 'REAL', 'BLOB'].map((entry) => ({ value: entry, label: entry })) },
            { key: 'notNull', label: 'NOT NULL', type: 'boolean', default: false },
            { key: 'primary', label: 'PRIMARY KEY', type: 'boolean', default: false },
            { key: 'unique', label: 'UNIQUE', type: 'boolean', default: false },
            { key: 'default', label: 'Default', type: 'string', default: '' },
          ],
        },
      ],
    },
  ],
  generate: (value) => {
    const statements: string[] = ['-- generated by AMIN CONFIG STUDIO (D1 / SQLite)'];
    for (const table of rows(value.tables)) {
      const name = text(table.name, 'items');
      const columns = rows(table.columns).map((column) => {
        const parts = [`  ${text(column.name, 'id')}`, text(column.type, 'TEXT')];
        if (flag(column.primary)) parts.push('PRIMARY KEY');
        if (flag(column.notNull)) parts.push('NOT NULL');
        if (flag(column.unique)) parts.push('UNIQUE');
        if (column.default) parts.push(`DEFAULT ${text(column.default)}`);
        return parts.join(' ');
      });
      statements.push(`CREATE TABLE IF NOT EXISTS ${name} (\n${columns.join(',\n')}\n);`);
      statements.push(`CREATE INDEX IF NOT EXISTS idx_${name}_created ON ${name}(created_at);`);
    }
    return statements.join('\n\n') + '\n';
  },
};

const r2Generator: Generator = {
  id: 'r2',
  label: 'Cloudflare R2 — bucket policy',
  group: 'cloudflare',
  language: 'json',
  description: 'CORS and lifecycle rules for a bucket, in the shape the API takes.',
  fields: [
    { key: 'bucket', label: 'Bucket', type: 'string', required: true, default: 'files' },
    { key: 'origins', label: 'Allowed origins', type: 'list', default: ['https://app.example.com'] },
    { key: 'methods', label: 'Methods', type: 'list', default: ['GET', 'PUT'] },
    { key: 'expireDays', label: 'Expire objects after (days, 0 = never)', type: 'number', default: 30, min: 0 },
  ],
  generate: (value) =>
    JSON.stringify(
      {
        bucket: text(value.bucket, 'files'),
        cors: [
          {
            allowed: {
              origins: list(value.origins),
              methods: list(value.methods),
              headers: ['*'],
            },
            maxAgeSeconds: 3600,
          },
        ],
        lifecycle: num(value.expireDays, 0) > 0 ? [{ id: 'expire', enabled: true, conditions: { prefix: '' }, deleteAfterDays: num(value.expireDays, 30) }] : [],
      },
      null,
      2,
    ) + '\n',
};

const workerSkeletonGenerator: Generator = {
  id: 'workers',
  label: 'Cloudflare Worker — skeleton',
  group: 'cloudflare',
  language: 'typescript',
  description: 'A working Worker with a health route, JSON errors and a binding example.',
  fields: [
    { key: 'name', label: 'Name', type: 'string', default: 'my-worker' },
    { key: 'route', label: 'API prefix', type: 'string', default: '/api' },
    { key: 'withD1', label: 'Uses D1', type: 'boolean', default: true },
  ],
  generate: (value) => {
    const prefix = text(value.route, '/api');
    return `// generated by AMIN CONFIG STUDIO
export interface Env {${flag(value.withD1, true) ? '\n  DB: D1Database;\n' : ''}}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '${prefix}/health') return json({ ok: true, service: ${JSON.stringify(text(value.name, 'my-worker'))} });
${flag(value.withD1, true) ? `    if (url.pathname === '${prefix}/items') {\n      const { results } = await env.DB.prepare('SELECT * FROM items ORDER BY id DESC LIMIT 50').all();\n      return json({ items: results });\n    }\n` : ''}
    return json({ error: 'not found' }, 404);
  },
};
`;
  },
};

const docsGenerator: Generator = {
  id: 'markdown',
  label: 'Markdown — documentation page',
  group: 'docs',
  language: 'markdown',
  description: 'A documentation skeleton for a service: purpose, endpoints, configuration, runbook.',
  fields: [
    { key: 'title', label: 'Title', type: 'string', required: true, default: 'Service' },
    { key: 'owner', label: 'Owner', type: 'string', default: 'platform' },
    { key: 'endpoints', label: 'Endpoints', type: 'rows', default: [{ method: 'GET', path: '/health', note: 'liveness' }], fields: [
      { key: 'method', label: 'Method', type: 'string', default: 'GET' },
      { key: 'path', label: 'Path', type: 'string', required: true },
      { key: 'note', label: 'Note', type: 'string' },
    ] },
  ],
  generate: (value) =>
    `# ${text(value.title, 'Service')}\n\n> owned by ${text(value.owner, 'platform')}\n\n## Purpose\n\n## Endpoints\n\n| Method | Path | Note |\n| --- | --- | --- |\n${rows(
      value.endpoints,
    )
      .map((endpoint) => `| ${text(endpoint.method, 'GET')} | \`${text(endpoint.path)}\` | ${text(endpoint.note)} |`)
      .join('\n')}\n\n## Configuration\n\n| Key | Meaning | Default |\n| --- | --- | --- |\n\n## Runbook\n\n1. Check the health endpoint.\n2. Read the logs.\n3. Roll back if the error rate is above 1%.\n`,
};


const terraformGenerator: Generator = {
  id: 'terraform',
  label: 'Terraform — Cloudflare provider',
  group: 'cloudflare',
  language: 'hcl',
  description: 'A Cloudflare resource set: Worker, DNS record, KV namespace and a variable block.',
  fields: [
    { key: 'worker', label: 'Worker name', type: 'string', required: true, default: 'my-worker' },
    { key: 'zone', label: 'Zone name', type: 'string', default: 'example.com' },
    { key: 'record', label: 'DNS name', type: 'string', default: 'api' },
    { key: 'target', label: 'DNS target', type: 'string', default: 'my-worker.example.workers.dev' },
    { key: 'proxied', label: 'Proxied (orange cloud)', type: 'boolean', default: true },
    { key: 'kv', label: 'KV binding name', type: 'string', default: 'CACHE' },
  ],
  generate: (value) => {
    const worker = text(value.worker, 'my-worker');
    return `terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }
  }
}

variable "cloudflare_api_token" {
  type      = string
  sensitive = true
}

variable "zone_id" {
  type = string
}

variable "account_id" {
  type = string
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

resource "cloudflare_workers_kv_namespace" "store" {
  account_id = var.account_id
  title      = "${worker}-${text(value.kv, 'CACHE').toLowerCase()}"
}

resource "cloudflare_record" "service" {
  zone_id = var.zone_id
  name    = ${JSON.stringify(text(value.record, 'api'))}
  type    = "CNAME"
  value   = ${JSON.stringify(text(value.target, `my-worker.example.workers.dev`))}
  proxied = ${flag(value.proxied, true)}
  comment = "managed by AMIN CONFIG STUDIO"
}

output "worker_name" {
  value = ${JSON.stringify(worker)}
}

output "kv_namespace_id" {
  value     = cloudflare_workers_kv_namespace.store.id
  sensitive = false
}
`;
  },
};

const systemdGenerator: Generator = {
  id: 'systemd',
  label: 'systemd — hardened service unit',
  group: 'infra',
  language: 'ini',
  description: 'A service unit with restart policy, sandboxing and resource limits.',
  fields: [
    { key: 'name', label: 'Unit name', type: 'string', required: true, default: 'app' },
    { key: 'description', label: 'Description', type: 'string', default: 'Application service' },
    { key: 'user', label: 'Run as user', type: 'string', default: 'app' },
    { key: 'exec', label: 'ExecStart', type: 'string', required: true, default: '/usr/local/bin/app --port 8080' },
    { key: 'workingDir', label: 'WorkingDirectory', type: 'string', default: '/opt/app' },
    { key: 'envFile', label: 'EnvironmentFile', type: 'string', default: '/etc/app/app.env' },
    { key: 'memoryMax', label: 'MemoryMax', type: 'string', default: '512M' },
    { key: 'cpuQuota', label: 'CPUQuota', type: 'string', default: '80%' },
    { key: 'port', label: 'Port (exposed in doc only)', type: 'port', default: 8080 },
  ],
  generate: (value) => {
    const name = text(value.name, 'app');
    return `[Unit]
Description=${text(value.description, 'Application service')}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${text(value.user, 'app')}
Group=${text(value.user, 'app')}
WorkingDirectory=${text(value.workingDir, '/opt/app')}
EnvironmentFile=-${text(value.envFile, '/etc/app/app.env')}
ExecStart=${text(value.exec, '/usr/local/bin/app --port 8080')}
Restart=on-failure
RestartSec=3
TimeoutStopSec=20
KillSignal=SIGTERM
UMask=0027

# sandboxing
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=true
LockPersonality=true
MemoryDenyWriteExecute=true
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM

# limits
MemoryMax=${text(value.memoryMax, '512M')}
CPUQuota=${text(value.cpuQuota, '80%')}
TasksMax=256
LimitNOFILE=8192

[Install]
WantedBy=multi-user.target
# listens on port ${num(value.port, 8080)}
`;
  },
};

export const GENERATORS: Generator[] = [
  nginxGenerator,
  caddyGenerator,
  apacheGenerator,
  composeGenerator,
  dockerfileGenerator,
  k8sGenerator,
  githubActionsGenerator,
  gitlabCiGenerator,
  wranglerGenerator,
  dnsGenerator,
  wafGenerator,
  accessGenerator,
  r2Generator,
  sqlGenerator,
  workerSkeletonGenerator,
  docsGenerator,
  terraformGenerator,
  systemdGenerator,
];

export const generatorById = (id: string): Generator | undefined => GENERATORS.find((generator) => generator.id === id);
