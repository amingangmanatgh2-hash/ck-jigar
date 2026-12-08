/** The dashboard shows numbers the server computed a moment ago — nothing is hard-coded. */
import { api, type Stats } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Card, EmptyState, Spinner, StatTile } from '../components/ui';
import { useAsync } from '../components/ui';
import { localiseNumber } from '../i18n';

const QUICK = [
  { id: 'studio', title: { fa: 'تولید کانفیگ', en: 'Generate a config' }, hint: { fa: 'nginx، compose، wrangler، TLS…', en: 'nginx, compose, wrangler, TLS…' } },
  { id: 'network', title: { fa: 'عیب‌یابی دامنه', en: 'Diagnose a domain' }, hint: { fa: 'DNS، HTTPS، HSTS، CSP', en: 'DNS, HTTPS, HSTS, CSP' } },
  { id: 'connections', title: { fa: 'پروفایل اتصال', en: 'Connection profile' }, hint: { fa: 'WireGuard، SSH، پروکسی', en: 'WireGuard, SSH, proxy' } },
  { id: 'automations', title: { fa: 'اتوماسیون', en: 'Automation' }, hint: { fa: 'کران و وبهوک امضاشده', en: 'Cron and signed webhooks' } },
];

export const DashboardPage = ({ onNavigate }: { onNavigate: (page: string) => void }) => {
  const { t, lang, user } = useApp();
  const { data, pending, error } = useAsync<Stats>(() => api.get<Stats>('/api/stats'), []);

  if (pending && !data) return <Spinner label={t('common.loading')} />;
  if (error) return <EmptyState title={t('error.network')} hint={error} />;
  if (!data) return <EmptyState title={t('common.empty')} />;

  const stats = data.stats;
  const tiles = [
    { key: 'configurations', label: t('dash.configs') },
    { key: 'versions', label: t('dash.versions') },
    { key: 'profiles', label: t('dash.profiles') },
    { key: 'automations', label: t('dash.automations') },
    { key: 'templates', label: t('dash.templates') },
    { key: 'runs24h', label: t('dash.runs') },
    { key: 'backups', label: t('dash.backups') },
  ];

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold">{t('dash.title')}</h1>
          <p className="text-xs text-muted">
            {t('dash.subtitle')} — {user?.role}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="accent">{data.formats.total} formats</Badge>
          <Badge tone={data.runtime.ai ? 'ok' : 'muted'}>{data.runtime.ai ? 'Workers AI' : 'offline engine'}</Badge>
          <Badge tone={data.runtime.kv ? 'ok' : 'muted'}>KV</Badge>
          <Badge tone={data.runtime.r2 ? 'ok' : 'muted'}>R2</Badge>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {tiles.map((tile, index) => (
          <StatTile key={tile.key} label={tile.label} value={stats[tile.key] ?? 0} tone={index === 0 ? 'accent' : 'default'} />
        ))}
        <StatTile label={t('dash.formats')} value={`${data.formats.data}+${data.formats.generators}`} hint={lang === 'fa' ? 'داده + مولد' : 'data + generators'} />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card title={t('dash.quick')}>
          <div className="grid gap-2 sm:grid-cols-2">
            {QUICK.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className="rounded-xl border border-line/70 bg-ink/40 p-3 text-start transition-colors hover:border-accent/50 hover:bg-accent/5"
              >
                <p className="text-xs font-medium text-text">{item.title[lang]}</p>
                <p className="mt-0.5 text-[11px] text-muted">{item.hint[lang]}</p>
              </button>
            ))}
          </div>
        </Card>

        <Card title={t('dash.recent')}>
          {data.recent.configurations.length === 0 ? (
            <EmptyState title={t('dash.noRecent')} hint={lang === 'fa' ? 'از استودیو کانفیگ شروع کنید.' : 'Start in the config studio.'} />
          ) : (
            <ul className="divide-y divide-line/60">
              {data.recent.configurations.map((configuration) => (
                <li key={configuration.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <span className="truncate">{configuration.name}</span>
                  <span className="flex items-center gap-2 text-muted">
                    <Badge>{configuration.format}</Badge>
                    <span className="text-[10px]">{new Date(configuration.updated_at).toLocaleString(lang === 'fa' ? 'fa-IR' : 'en-GB')}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t('dash.recentRuns')}>
          {data.recent.runs.length === 0 ? (
            <EmptyState title={t('common.empty')} />
          ) : (
            <ul className="divide-y divide-line/60">
              {data.recent.runs.map((run) => (
                <li key={run.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <span className="truncate">{run.name}</span>
                  <span className="flex items-center gap-2">
                    <Badge tone={run.status === 'success' ? 'ok' : run.status === 'failed' ? 'danger' : 'muted'}>{run.status}</Badge>
                    <span className="text-[10px] text-muted">{new Date(run.started_at).toLocaleTimeString(lang === 'fa' ? 'fa-IR' : 'en-GB')}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t('dash.runtime')}>
          <dl className="grid grid-cols-2 gap-2 text-xs">
            {[
              ['Version', data.runtime.version],
              ['Environment', data.runtime.environment],
              ['Backup size', `${Math.round((stats.backupBytes ?? 0) / 1024)} KB`],
              ['Users', localiseNumber(stats.users ?? 0, lang)],
              ['API keys', localiseNumber(stats.apiKeys ?? 0, lang)],
              ['Audit rows (24h)', localiseNumber(stats.audit24h ?? 0, lang)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-line/60 bg-ink/40 p-2">
                <dt className="text-[10px] uppercase tracking-wide text-muted">{label}</dt>
                <dd className="text-xs">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
    </div>
  );
};

export default DashboardPage;
