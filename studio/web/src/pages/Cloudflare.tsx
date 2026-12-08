/** Cloudflare control centre. The token is typed once, stored encrypted, and never comes back to this page. */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, DataTable, EmptyState, Label, Modal, Select, Spinner, TextArea, TextInput, Tabs } from '../components/ui';

type Account = { id: number; name: string; account_id: string; token_hint: string; created_at: number; last_checked: number | null; last_state: string };
type Resources = {
  accountId: string;
  accountName: string;
  tokenHint: string;
  workers: { name: string; modified: string | null }[];
  d1: { id: string; name: string }[];
  kv: { id: string; title: string }[];
  r2: { name: string }[];
  queues: { name: string }[];
  zones: { id: string; name: string; status: string; plan: string | null }[];
  partial: boolean;
  errors: string[];
};

export const CloudflarePage = () => {
  const { t, notify, lang } = useApp();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [active, setActive] = useState<Account | null>(null);
  const [resources, setResources] = useState<Resources | null>(null);
  const [pending, setPending] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [tab, setTab] = useState('workers');
  const [rawPath, setRawPath] = useState('/accounts/{account}/workers/scripts');
  const [rawMethod, setRawMethod] = useState('GET');
  const [rawBody, setRawBody] = useState('{}');
  const [rawResult, setRawResult] = useState<string>('');
  const [purgeZone, setPurgeZone] = useState('');
  const [purgeFiles, setPurgeFiles] = useState('');

  const load = async () => {
    setPending(true);
    try {
      const response = await api.get<{ accounts: Account[]; keySource: string }>('/api/cloudflare/accounts');
      setAccounts(response.accounts);
      if (!active && response.accounts.length === 1) void openAccount(response.accounts[0]);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setPending(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openAccount = async (account: Account) => {
    setActive(account);
    setBusy(true);
    setResources(null);
    try {
      const response = await api.get<Resources>(`/api/cloudflare/accounts/${account.id}/resources`);
      setResources(response);
      setPurgeZone(response.zones[0]?.id ?? '');
      setRawPath(rawPath.replace('{account}', response.accountId));
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const addAccount = async () => {
    setBusy(true);
    try {
      await api.post('/api/cloudflare/accounts', { name, token, accountId });
      notify(t('toast.created'), 'ok');
      setOpen(false);
      setName('');
      setToken('');
      setAccountId('');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const verify = async (account: Account) => {
    try {
      const response = await api.post<{ state: string; ok: boolean }>(`/api/cloudflare/accounts/${account.id}/check`, {});
      notify(`token: ${response.state}`, response.ok ? 'ok' : 'error');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const callRaw = async () => {
    if (!active) return;
    setBusy(true);
    try {
      const payload = rawMethod === 'GET' || rawMethod === 'DELETE' ? undefined : JSON.parse(rawBody || '{}');
      const response = await api.post<{ ok: boolean; result: unknown; info: unknown }>(`/api/cloudflare/accounts/${active.id}/raw`, {
        path: rawPath.replace('{account}', active.account_id),
        method: rawMethod,
        payload,
      });
      setRawResult(JSON.stringify(response, null, 2));
      notify('called', 'ok');
    } catch (error) {
      notify((error as Error).message, 'error');
      setRawResult(String((error as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const purge = async (everything: boolean) => {
    if (!active || !purgeZone) return;
    setBusy(true);
    try {
      await api.post(`/api/cloudflare/accounts/${active.id}/cache/purge`, {
        zoneId: purgeZone,
        everything,
        files: purgeFiles.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean),
      });
      notify(t('toast.saved'), 'ok');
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
          <h1 className="text-lg font-semibold">{t('cloudflare.title')}</h1>
          <p className="text-xs text-muted">{t('cloudflare.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          {busy && <Spinner />}
          <Button variant="primary" onClick={() => setOpen(true)}>
            + {t('cloudflare.addAccount')}
          </Button>
        </div>
      </header>

      {pending ? (
        <Spinner label={t('common.loading')} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title={t('cloudflare.notConnected')}
          hint={lang === 'fa' ? 'یک توکن با دسترسی Workers، D1، KV، R2 و Zone بسازید و همین‌جا وارد کنید.' : 'Create a token with Workers, D1, KV, R2 and Zone access and paste it here.'}
          action={<Button onClick={() => setOpen(true)}>{t('cloudflare.addAccount')}</Button>}
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
          <div className="space-y-2">
            {accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                onClick={() => openAccount(account)}
                className={`w-full rounded-xl border p-3 text-start transition-colors ${active?.id === account.id ? 'border-accent/50 bg-accent/5' : 'border-line/70 bg-surface/50 hover:border-accent/30'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">{account.name}</span>
                  <Badge tone={account.last_state === 'active' ? 'ok' : 'warn'}>{account.last_state || 'unknown'}</Badge>
                </div>
                <p className="mono mt-1 text-[10px] text-muted">{account.account_id}</p>
                <p className="mono text-[10px] text-muted/70">token {account.token_hint}</p>
                <div className="mt-2 flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => verify(account)}>
                    {t('cloudflare.verify')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!window.confirm(t('common.confirmDelete'))) return;
                      await api.del(`/api/cloudflare/accounts/${account.id}`);
                      setActive(null);
                      setResources(null);
                      await load();
                    }}
                  >
                    {t('common.delete')}
                  </Button>
                </div>
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {resources && (
              <Card title={`${resources.accountName} · ${resources.accountId}`} subtitle={`token ${resources.tokenHint}`}>
                <Tabs
                  tabs={[
                    { id: 'workers', label: t('cloudflare.workers'), badge: resources.workers.length },
                    { id: 'data', label: 'D1 / KV / R2', badge: resources.d1.length + resources.kv.length + resources.r2.length },
                    { id: 'zones', label: t('cloudflare.zones'), badge: resources.zones.length },
                    { id: 'cache', label: t('cloudflare.purge') },
                    { id: 'raw', label: 'API' },
                  ]}
                  active={tab}
                  onChange={setTab}
                />

                <div className="mt-3">
                  {tab === 'workers' && (
                    <DataTable
                      columns={['name', 'modified']}
                      rows={resources.workers.map((worker) => [<span className="mono">{worker.name}</span>, worker.modified ? new Date(worker.modified).toLocaleString() : '—'])}
                      empty={t('common.empty')}
                    />
                  )}
                  {tab === 'data' && (
                    <div className="grid gap-3 md:grid-cols-3">
                      <div>
                        <p className="mb-1 text-[11px] uppercase tracking-wide text-muted">D1</p>
                        <ul className="space-y-1 text-[11px]">
                          {resources.d1.map((entry) => (
                            <li key={entry.id} className="mono truncate">{entry.name}</li>
                          ))}
                          {resources.d1.length === 0 && <li className="text-muted">—</li>}
                        </ul>
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] uppercase tracking-wide text-muted">KV</p>
                        <ul className="space-y-1 text-[11px]">
                          {resources.kv.map((entry) => (
                            <li key={entry.id} className="mono truncate">{entry.title}</li>
                          ))}
                          {resources.kv.length === 0 && <li className="text-muted">—</li>}
                        </ul>
                      </div>
                      <div>
                        <p className="mb-1 text-[11px] uppercase tracking-wide text-muted">R2 / Queues</p>
                        <ul className="space-y-1 text-[11px]">
                          {resources.r2.map((entry) => (
                            <li key={entry.name} className="mono truncate">{entry.name}</li>
                          ))}
                          {resources.queues.map((entry) => (
                            <li key={entry.name} className="mono truncate">queue: {entry.name}</li>
                          ))}
                          {resources.r2.length === 0 && resources.queues.length === 0 && <li className="text-muted">—</li>}
                        </ul>
                      </div>
                    </div>
                  )}
                  {tab === 'zones' && (
                    <DataTable
                      columns={['zone', 'status', 'plan']}
                      rows={resources.zones.map((zone) => [zone.name, <Badge tone={zone.status === 'active' ? 'ok' : 'warn'}>{zone.status}</Badge>, zone.plan ?? '—'])}
                      empty={t('common.empty')}
                    />
                  )}
                  {tab === 'cache' && (
                    <div className="space-y-2">
                      <Label>{lang === 'fa' ? 'زون' : 'Zone'}</Label>
                      <Select value={purgeZone} onChange={setPurgeZone} options={resources.zones.map((zone) => ({ value: zone.id, label: zone.name }))} />
                      <Label>{lang === 'fa' ? 'فایل‌ها (هر خط یک نشانی)' : 'Files (one URL per line)'}</Label>
                      <TextArea mono dir="ltr" rows={4} value={purgeFiles} onChange={setPurgeFiles} />
                      <div className="flex gap-2">
                        <Button disabled={!purgeZone} onClick={() => purge(false)}>
                          {t('cloudflare.purge')}
                        </Button>
                        <Button variant="danger" disabled={!purgeZone} onClick={() => purge(true)}>
                          {lang === 'fa' ? 'پاک‌سازی کامل کش' : 'Purge everything'}
                        </Button>
                      </div>
                    </div>
                  )}
                  {tab === 'raw' && (
                    <div className="space-y-2">
                      <p className="text-[11px] text-muted">
                        {lang === 'fa'
                          ? 'درگاه محدود به مسیرهای /accounts، /zones، /user و /graphql. توکن هرگز در پاسخ برنمی‌گردد.'
                          : 'A guarded proxy limited to /accounts, /zones, /user and /graphql. The token is never echoed back.'}
                      </p>
                      <div className="flex gap-2">
                        <Select value={rawMethod} onChange={setRawMethod} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => ({ value: method, label: method }))} />
                        <TextInput value={rawPath} onChange={setRawPath} dir="ltr" />
                      </div>
                      {rawMethod !== 'GET' && <TextArea mono dir="ltr" rows={4} value={rawBody} onChange={setRawBody} />}
                      <Button onClick={callRaw} disabled={busy}>
                        send
                      </Button>
                      {rawResult && <CodeBlock text={rawResult} maxHeight={280} />}
                    </div>
                  )}
                </div>

                {resources.partial && (
                  <div className="mt-3 rounded-lg border border-warn/40 bg-warn/10 p-2 text-[11px] text-warn">
                    {lang === 'fa' ? 'بخشی از منابع خوانده نشد (دسترسی توکن):' : 'Some resources could not be read (token scopes):'} {resources.errors.join(' · ')}
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={t('cloudflare.addAccount')}>
        <div className="space-y-3">
          <div>
            <Label>{t('common.name')}</Label>
            <TextInput value={name} onChange={setName} placeholder="production" />
          </div>
          <div>
            <Label hint={<span className="text-[10px] text-muted/70">{t('cloudflare.tokenHint')}</span>}>{t('cloudflare.token')}</Label>
            <TextInput value={token} onChange={setToken} dir="ltr" type="password" placeholder="••••••••••••" />
          </div>
          <div>
            <Label hint={<span className="text-[10px] text-muted/70">{lang === 'fa' ? 'اگر خالی بماند و توکن فقط یک حساب ببیند، خودکار پر می‌شود' : 'leave empty if the token sees exactly one account'}</span>}>
              {t('cloudflare.accountId')}
            </Label>
            <TextInput value={accountId} onChange={setAccountId} dir="ltr" placeholder="c7c787887fc9fab25af0db15ebbf46f5" />
          </div>
          <p className="rounded-lg border border-line/70 bg-ink/40 p-2 text-[11px] text-muted">
            {lang === 'fa'
              ? 'توکن پیش از ذخیره با فراخوانی /user/tokens/verify بررسی می‌شود، سپس با AES-GCM رمز می‌شود. کلید در Worker secret (STUDIO_KEY) یا در D1 نگه داشته می‌شود و در پاسخ‌ها بازنمی‌گردد.'
              : 'The token is verified against /user/tokens/verify before being stored, then encrypted with AES-GCM. The key lives in the STUDIO_KEY secret or in D1, and is never returned.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={busy || token.length < 20} onClick={addAccount}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default CloudflarePage;
