/** Network lab: five tools that all call real endpoints — DNS-over-HTTPS, the URL fetcher, the X.509 reader, BigInt maths. */
import { useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, DataTable, EmptyState, Label, Select, Spinner, Tabs, TextArea, TextInput } from '../components/ui';

type DnsResult = {
  name: string;
  type: string;
  resolvers: { resolver: string; ok: boolean; status: number | null; ms: number; error: string | null; answers: { name: string; ttl: number; type: string; data: string }[] }[];
  propagation: { agreed: boolean; reachable: number; total: number; note: string };
};

type HeaderResult = {
  finalUrl: string;
  status: number;
  totalMs: number;
  chain: { url: string; status: number; location: string | null; ms: number }[];
  headers: Record<string, string>;
  audit: { header: string; present: boolean; ok: boolean; value: string; why: string }[];
  score: number;
  cors: { allowOrigin: string | null; wildcard: boolean };
  cache: { control: string | null; cfCacheStatus: string | null };
  cookies: { secure: boolean; httpOnly: boolean; sameSite: boolean };
};

type CertResult = {
  certificate: {
    subject: string;
    issuer: string;
    commonName: string;
    serial: string;
    notBefore: string | null;
    notAfter: string | null;
    daysRemaining: number | null;
    sans: string[];
    keyType: string;
    keyBits: number | null;
    signatureAlgorithm: string;
    selfSigned: boolean;
    expired: boolean;
    warnings: string[];
  };
};

type CidrResult = {
  subnet: {
    version: number;
    network: string;
    prefix: number;
    netmask: string;
    wildcard: string;
    broadcast: string | null;
    firstHost: string;
    lastHost: string;
    hostCount: string;
    totalAddresses: string;
    scope: string;
    cidr: string;
  };
  split: { prefix: number; subnets: string[] } | null;
  binary: { network: string; mask: string } | null;
};

type DiagResult = { host: string; checks: { id: string; label: string; ok: boolean; detail: string; ms?: number }[]; score: number; passed: number; total: number };

export const NetworkPage = () => {
  const { t, notify, lang } = useApp();
  const [tab, setTab] = useState('dns');
  const [busy, setBusy] = useState(false);

  const [host, setHost] = useState('example.com');
  const [recordType, setRecordType] = useState('A');
  const [dns, setDns] = useState<DnsResult | null>(null);

  const [url, setUrl] = useState('https://example.com');
  const [headers, setHeaders] = useState<HeaderResult | null>(null);

  const [pem, setPem] = useState('');
  const [cert, setCert] = useState<CertResult['certificate'] | null>(null);

  const [cidr, setCidr] = useState('192.168.10.0/24');
  const [splitPrefix, setSplitPrefix] = useState('26');
  const [cidrResult, setCidrResult] = useState<CidrResult | null>(null);
  const [rangeFirst, setRangeFirst] = useState('10.0.0.1');
  const [rangeLast, setRangeLast] = useState('10.0.0.6');
  const [rangeResult, setRangeResult] = useState<{ cidrs: string[] } | null>(null);

  const [diag, setDiag] = useState<DiagResult | null>(null);

  const guard = async (run: () => Promise<void>) => {
    setBusy(true);
    try {
      await run();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('network.title')}</h1>
          <p className="text-xs text-muted">{t('network.subtitle')}</p>
        </div>
        {busy && <Spinner />}
      </header>

      <Tabs
        tabs={[
          { id: 'dns', label: t('network.dns') },
          { id: 'headers', label: t('network.headers') },
          { id: 'tls', label: t('network.tls') },
          { id: 'cidr', label: t('network.cidr') },
          { id: 'diag', label: t('network.diagnostics') },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'dns' && (
        <div className="space-y-3">
          <Card title={t('network.dnsPropagation')}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[220px] flex-1">
                <Label>{t('network.hostname')}</Label>
                <TextInput value={host} onChange={setHost} dir="ltr" placeholder="example.com" />
              </div>
              <div className="w-28">
                <Label>{t('network.type')}</Label>
                <Select value={recordType} onChange={setRecordType} options={['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'SRV', 'CAA'].map((type) => ({ value: type, label: type }))} />
              </div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  guard(async () => {
                    setDns(await api.get<DnsResult>(`/api/network/dns?name=${encodeURIComponent(host)}&type=${recordType}`));
                  })
                }
              >
                {t('network.lookup')}
              </Button>
            </div>
          </Card>

          {dns && (
            <Card
              title={`${dns.name} · ${dns.type}`}
              action={<Badge tone={dns.propagation.agreed ? 'ok' : 'warn'}>{dns.propagation.agreed ? t('network.propagationOk') : t('network.propagationDiff')}</Badge>}
              subtitle={`${dns.propagation.reachable}/${dns.propagation.total} · ${dns.propagation.note}`}
            >
              <div className="grid gap-2 md:grid-cols-3">
                {dns.resolvers.map((resolver) => (
                  <div key={resolver.resolver} className="rounded-lg border border-line/70 bg-ink/40 p-2.5">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-xs font-medium">{resolver.resolver}</span>
                      <span className="text-[10px] text-muted">{resolver.ms} ms</span>
                    </div>
                    {resolver.ok ? (
                      <ul className="space-y-0.5">
                        {resolver.answers.length === 0 && <li className="text-[11px] text-muted">no answer</li>}
                        {resolver.answers.map((answer, index) => (
                          <li key={index} className="mono break-all text-[11px] text-text">
                            {answer.type} {answer.data} <span className="text-muted/60">t{answer.ttl}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[11px] text-warn">{resolver.error ?? 'failed'}</p>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === 'headers' && (
        <div className="space-y-3">
          <Card title={t('network.headers')}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[260px] flex-1">
                <Label>{t('network.url')}</Label>
                <TextInput value={url} onChange={setUrl} dir="ltr" placeholder="https://example.com/path" />
              </div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  guard(async () => {
                    setHeaders(await api.post<HeaderResult>('/api/network/headers/inspect', { url }));
                  })
                }
              >
                {t('network.run')}
              </Button>
            </div>
          </Card>

          {headers && (
            <div className="grid gap-3 lg:grid-cols-2">
              <Card title={`${headers.status} · ${headers.totalMs} ms`} subtitle={headers.finalUrl}>
                <div className="mb-2 flex flex-wrap gap-1">
                  {headers.chain.map((hop, index) => (
                    <Badge key={index} tone={hop.status < 400 ? 'ok' : 'warn'}>
                      {hop.status} {new URL(hop.url).hostname}
                    </Badge>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded border border-line/60 p-2">
                    <p className="text-muted">CORS</p>
                    <p className="mono break-all">{headers.cors.allowOrigin ?? '—'}</p>
                  </div>
                  <div className="rounded border border-line/60 p-2">
                    <p className="text-muted">Cache</p>
                    <p className="mono break-all">{headers.cache.control ?? '—'} {headers.cache.cfCacheStatus ?? ''}</p>
                  </div>
                  <div className="rounded border border-line/60 p-2">
                    <p className="text-muted">Cookie flags</p>
                    <p>{headers.cookies.secure ? 'Secure ' : ''}{headers.cookies.httpOnly ? 'HttpOnly ' : ''}{headers.cookies.sameSite ? 'SameSite' : ''}</p>
                  </div>
                  <div className="rounded border border-line/60 p-2">
                    <p className="text-muted">Header score</p>
                    <p className="text-base font-semibold">{headers.score}/100</p>
                  </div>
                </div>
              </Card>

              <Card title={t('network.score')}>
                <ul className="space-y-1.5">
                  {headers.audit.map((entry) => (
                    <li key={entry.header} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="mono">{entry.header}</span>
                      <span className={entry.ok ? 'text-ok' : entry.present ? 'text-warn' : 'text-muted'}>{entry.ok ? 'ok' : entry.present ? 'weak' : 'missing'}</span>
                    </li>
                  ))}
                </ul>
                <details className="mt-3">
                  <summary className="cursor-pointer text-[11px] text-muted">raw headers</summary>
                  <CodeBlock text={Object.entries(headers.headers).map(([key, value]) => `${key}: ${value}`).join('\n')} maxHeight={240} />
                </details>
              </Card>
            </div>
          )}
        </div>
      )}

      {tab === 'tls' && (
        <div className="space-y-3">
          <Card title={t('network.tls')} subtitle={lang === 'fa' ? 'گواهی PEM را بچسبانید؛ تحلیل محلی و بدون شبکه انجام می‌شود.' : 'Paste a PEM certificate; the parsing happens locally, with no network call.'}>
            <Label>{t('network.pem')}</Label>
            <TextArea mono dir="ltr" rows={8} value={pem} onChange={setPem} placeholder="-----BEGIN CERTIFICATE-----" />
            <div className="mt-2 flex gap-2">
              <Button
                variant="primary"
                disabled={busy || !pem.trim()}
                onClick={() =>
                  guard(async () => {
                    const response = await api.post<CertResult>('/api/network/tls/parse', { pem });
                    setCert(response.certificate);
                  })
                }
              >
                {t('network.parse')}
              </Button>
              <Button
                variant="ghost"
                onClick={async () => {
                  try {
                    setPem(await navigator.clipboard.readText());
                  } catch {
                    notify('clipboard blocked by the browser', 'error');
                  }
                }}
              >
                paste
              </Button>
            </div>
          </Card>

          {cert && (
            <Card
              title={cert.commonName || cert.subject}
              action={<Badge tone={cert.expired ? 'danger' : (cert.daysRemaining ?? 99) < 22 ? 'warn' : 'ok'}>{cert.expired ? 'expired' : `${cert.daysRemaining} ${t('network.days')}`}</Badge>}
            >
              <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {[
                  ['Subject', cert.subject],
                  ['Issuer', cert.issuer],
                  ['Key', `${cert.keyType} ${cert.keyBits ?? ''}`],
                  ['Signature', cert.signatureAlgorithm],
                  ['Not before', cert.notBefore ?? '—'],
                  ['Not after', cert.notAfter ?? '—'],
                  ['Self-signed', cert.selfSigned ? t('common.yes') : t('common.no')],
                  ['SANs', String(cert.sans.length)],
                  ['Serial', cert.serial.slice(0, 24)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-line/60 bg-ink/40 p-2">
                    <dt className="text-[10px] uppercase tracking-wide text-muted">{label}</dt>
                    <dd className="mono break-all text-[11px]">{value}</dd>
                  </div>
                ))}
              </dl>
              {cert.sans.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {cert.sans.map((name) => (
                    <Badge key={name}>{name}</Badge>
                  ))}
                </div>
              )}
              {cert.warnings.length > 0 && (
                <ul className="mt-3 space-y-1 rounded-lg border border-warn/40 bg-warn/10 p-2 text-[11px] text-warn">
                  {cert.warnings.map((warning) => (
                    <li key={warning}>→ {warning}</li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
      )}

      {tab === 'cidr' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card title={t('network.cidr')}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[200px] flex-1">
                <Label>{t('network.subnet')}</Label>
                <TextInput value={cidr} onChange={setCidr} dir="ltr" placeholder="10.0.0.0/24" />
              </div>
              <div className="w-24">
                <Label>{t('network.splitInto')}</Label>
                <TextInput value={splitPrefix} onChange={setSplitPrefix} dir="ltr" />
              </div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  guard(async () => {
                    setCidrResult(await api.get<CidrResult>(`/api/network/cidr?cidr=${encodeURIComponent(cidr)}&split=${encodeURIComponent(splitPrefix)}&count=8`));
                  })
                }
              >
                {t('network.run')}
              </Button>
            </div>

            {cidrResult && (
              <div className="mt-3 space-y-2">
                <dl className="grid grid-cols-2 gap-2 text-[11px]">
                  {[
                    ['Network', cidrResult.subnet.network],
                    ['Prefix', `/${cidrResult.subnet.prefix}`],
                    ['Netmask', cidrResult.subnet.netmask],
                    ['Wildcard', cidrResult.subnet.wildcard || '—'],
                    ['Broadcast', cidrResult.subnet.broadcast ?? '—'],
                    ['First host', cidrResult.subnet.firstHost],
                    ['Last host', cidrResult.subnet.lastHost],
                    ['Hosts', cidrResult.subnet.hostCount],
                    ['Total addresses', cidrResult.subnet.totalAddresses],
                    ['Scope', cidrResult.subnet.scope],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded border border-line/60 bg-ink/40 p-1.5">
                      <dt className="text-[10px] text-muted">{label}</dt>
                      <dd className="mono break-all">{value}</dd>
                    </div>
                  ))}
                </dl>
                {cidrResult.binary && (
                  <div className="rounded border border-line/60 bg-ink/60 p-2">
                    <p className="mono text-[10.5px] text-muted">{cidrResult.binary.network}</p>
                    <p className="mono text-[10.5px] text-muted">{cidrResult.binary.mask}</p>
                  </div>
                )}
                {cidrResult.split && cidrResult.split.subnets.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {cidrResult.split.subnets.map((subnet) => (
                      <Badge key={subnet} tone="accent">{subnet}</Badge>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card title={t('network.summarize')} subtitle={lang === 'fa' ? 'بازه را به کمترین مجموعه CIDR تبدیل می‌کند.' : 'Turns a first/last pair into the smallest CIDR set.'}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1">
                <Label>first</Label>
                <TextInput value={rangeFirst} onChange={setRangeFirst} dir="ltr" />
              </div>
              <div className="flex-1">
                <Label>last</Label>
                <TextInput value={rangeLast} onChange={setRangeLast} dir="ltr" />
              </div>
              <Button
                onClick={() =>
                  guard(async () => {
                    setRangeResult(await api.post<{ cidrs: string[] }>('/api/network/cidr/summarize', { first: rangeFirst, last: rangeLast }));
                  })
                }
              >
                {t('network.summarize')}
              </Button>
            </div>
            {rangeResult && (
              <div className="mt-3 flex flex-wrap gap-1">
                {rangeResult.cidrs.map((entry) => (
                  <Badge key={entry} tone="accent">{entry}</Badge>
                ))}
              </div>
            )}
            <div className="mt-4">
              <Label>{lang === 'fa' ? 'بررسی تعلق یک نشانی به زیرشبکه' : 'Is an address inside?'}</Label>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    guard(async () => {
                      const response = await api.post<{ inside: boolean; subnet: string; address: string }>('/api/network/cidr/check', { subnet: cidr, address: rangeFirst });
                      notify(`${rangeFirst} ${response.inside ? t('network.contained') : t('network.notContained')} ${response.subnet}`, response.inside ? 'ok' : 'info');
                    })
                  }
                >
                  {t('network.check')}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'diag' && (
        <div className="space-y-3">
          <Card title={t('network.diagnostics')}>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[240px] flex-1">
                <Label>{t('network.hostname')}</Label>
                <TextInput value={host} onChange={setHost} dir="ltr" placeholder="example.com" />
              </div>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  guard(async () => {
                    setDiag(await api.get<DiagResult>(`/api/network/diagnostics?host=${encodeURIComponent(host)}`));
                  })
                }
              >
                {t('network.run')}
              </Button>
            </div>
          </Card>

          {diag ? (
            <Card title={`${diag.host} · ${diag.score}/100`} subtitle={`${diag.passed}/${diag.total}`}>
              <ul className="space-y-1.5">
                {diag.checks.map((check) => (
                  <li key={check.id} className="flex items-start justify-between gap-3 rounded-lg border border-line/60 bg-ink/40 p-2 text-[11px]">
                    <span className="flex items-center gap-2">
                      <span className={check.ok ? 'text-ok' : 'text-danger'}>{check.ok ? '●' : '○'}</span>
                      {check.label}
                    </span>
                    <span className="mono max-w-[60%] break-all text-end text-muted">{check.detail}{check.ms ? ` · ${check.ms}ms` : ''}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : (
            <EmptyState title={t('network.diagnostics')} hint={lang === 'fa' ? 'نشانی میزبان را وارد کنید و اجرا بزنید.' : 'Enter a hostname and run the checks.'} />
          )}
        </div>
      )}
    </div>
  );
};

export default NetworkPage;
