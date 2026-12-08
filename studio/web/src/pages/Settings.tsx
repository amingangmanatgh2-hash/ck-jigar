/** Settings: appearance, account security, backups, and the admin view for owners. */
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { THEMES, useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, DataTable, EmptyState, Label, Select, Spinner, Tabs, TextInput, Toggle } from '../components/ui';

type AuditEntry = { id: number; action: string; target: string; created_at: number; email: string | null; meta: unknown };
type Backup = { id: number; kind: string; size: number; created_at: number };
type ApiKey = { id: number; name: string; prefix: string; scopes: string; created_at: number; last_used_at: number | null; revoked: number };
type SessionRow = { id: number; user_agent: string | null; ip: string | null; created_at: number; expires_at: number };
type Plugin = { id: number; slug: string; name: string; version: string; kind: string; enabled: number; built_in: number };
type Health = { ok: boolean; db: { ok: boolean; ms: number; tables: number }; kv: { ok?: boolean; configured?: boolean }; r2: { ok?: boolean; configured?: boolean }; ai: boolean; keySource: string; version: string };
type UserRow = { id: number; email: string; name: string; role: string; disabled: number };

export const SettingsPage = () => {
  const { t, notify, lang, settings, saveSettings, user, signOut } = useApp();
  const [tab, setTab] = useState('appearance');
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState(user?.name ?? '');
  const [password, setPassword] = useState('');
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [restored, setRestored] = useState<string>('');
  const [aiEnabled, setAiEnabled] = useState(true);

  const isAdmin = user?.role === 'owner' || user?.role === 'admin';

  const loadKeys = () => api.get<{ keys: ApiKey[] }>('/api/auth/api-keys').then((response) => setKeys(response.keys)).catch(() => undefined);
  const loadSessions = () => api.get<{ sessions: SessionRow[]; current: number | null }>('/api/auth/sessions').then((response) => setSessions(response.sessions)).catch(() => undefined);
  const loadBackups = () => api.get<{ backups: Backup[] }>('/api/backups').then((response) => setBackups(response.backups)).catch(() => undefined);
  const loadAudit = () => api.get<{ entries: AuditEntry[] }>('/api/admin/audit?limit=60').then((response) => setAudit(response.entries)).catch(() => undefined);
  const loadPlugins = () => api.get<{ plugins: Plugin[] }>('/api/admin/plugins').then((response) => setPlugins(response.plugins)).catch(() => undefined);
  const loadHealth = () => api.get<Health>('/api/admin/health').then(setHealth).catch(() => undefined);
  const loadUsers = () => api.get<{ users: UserRow[] }>('/api/auth/users').then((response) => setUsers(response.users)).catch(() => undefined);

  useEffect(() => {
    void loadKeys();
    void loadSessions();
    void loadBackups();
    if (isAdmin) {
      void loadAudit();
      void loadPlugins();
      void loadHealth();
      void loadUsers();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  const tabs = [
    { id: 'appearance', label: t('settings.appearance') },
    { id: 'account', label: t('settings.account') },
    { id: 'backups', label: t('settings.backups') },
    ...(isAdmin ? [{ id: 'admin', label: lang === 'fa' ? 'مدیریت' : 'Administration' }] : []),
  ];

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-lg font-semibold">{t('settings.title')}</h1>
        <p className="text-xs text-muted">{t('settings.subtitle')}</p>
      </header>

      <Tabs tabs={tabs} active={tab} onChange={setTab} />

      {tab === 'appearance' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card title={t('settings.theme')}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {THEMES.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => saveSettings({ theme: { ...settings.theme, preset: theme.id } })}
                  className={`rounded-lg border p-2 text-start text-xs transition-colors ${settings.theme?.preset === theme.id ? 'border-accent/60 bg-accent/10 text-accent' : 'border-line/70 hover:border-accent/40'}`}
                >
                  <span className={`mb-1 block h-6 rounded`} data-theme={theme.id} style={{ background: 'linear-gradient(120deg, rgb(var(--accent) / .8), rgb(var(--accent2) / .6))' }} />
                  {lang === 'fa' ? theme.labelFa : theme.label}
                </button>
              ))}
            </div>
            <div className="mt-3">
              <Label>{t('settings.accent')}</Label>
              <input
                type="color"
                value={settings.theme?.accent ?? '#22d3ee'}
                onChange={(event) => saveSettings({ theme: { ...settings.theme, accent: event.target.value } })}
                className="h-9 w-20 cursor-pointer rounded border border-line bg-transparent"
              />
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <div>
                <Label>{t('settings.language')}</Label>
                <Select value={settings.lang} onChange={(value) => saveSettings({ lang: value as 'fa' | 'en' })} options={[{ value: 'fa', label: 'فارسی' }, { value: 'en', label: 'English' }]} />
              </div>
              <div>
                <Label>{t('settings.density')}</Label>
                <Select value={settings.density} onChange={(value) => saveSettings({ density: value })} options={[{ value: 'comfortable', label: 'comfortable' }, { value: 'compact', label: 'compact' }]} />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted">
              {lang === 'fa' ? 'پوسته و جهت (RTL/LTR) بی‌درنگ روی کل سند اعمال و در حساب شما ذخیره می‌شود.' : 'Theme and direction (RTL/LTR) apply to the whole document and are stored on your account.'}
            </p>
          </Card>

          <Card title={t('settings.account')}>
            <div className="space-y-3">
              <div>
                <Label>{t('auth.name')}</Label>
                <TextInput value={name} onChange={setName} />
              </div>
              <div>
                <Label>{t('auth.password')} — {t('common.optional')}</Label>
                <TextInput value={password} onChange={setPassword} type="password" dir="ltr" placeholder="≥ 10" />
              </div>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api.patch('/api/auth/me', { name, ...(password ? { password } : {}) });
                      notify(t('toast.saved'), 'ok');
                      setPassword('');
                      if (password) await loadSessions();
                    } catch (error) {
                      notify((error as Error).message, 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {t('common.save')}
                </Button>
                <Button variant="ghost" onClick={signOut}>
                  {t('auth.signout')}
                </Button>
              </div>
              <div className="rounded-lg border border-line/70 bg-ink/40 p-2 text-[11px] text-muted">
                {user?.email} · {user?.role}
              </div>

              <div>
                <Label>{t('settings.sessions')}</Label>
                <ul className="space-y-1">
                  {sessions.map((session) => (
                    <li key={session.id} className="flex items-center justify-between gap-2 rounded border border-line/60 px-2 py-1 text-[11px]">
                      <span className="truncate">{session.user_agent ?? 'unknown client'}</span>
                      <span className="flex items-center gap-2 text-muted">
                        {session.ip ?? '—'}
                        <Button size="sm" variant="ghost" onClick={async () => { await api.del(`/api/auth/sessions/${session.id}`); await loadSessions(); }}>
                          ✕
                        </Button>
                      </span>
                    </li>
                  ))}
                  {sessions.length === 0 && <li className="text-[11px] text-muted">—</li>}
                </ul>
              </div>

              <div>
                <Label>{t('settings.apiKeys')}</Label>
                <ul className="space-y-1">
                  {keys.map((key) => (
                    <li key={key.id} className="flex items-center justify-between gap-2 rounded border border-line/60 px-2 py-1 text-[11px]">
                      <span>
                        {key.name} <span className="mono text-muted">azk_{key.prefix}_…</span>
                        {key.revoked ? <Badge tone="danger">revoked</Badge> : null}
                      </span>
                      <Button size="sm" variant="ghost" onClick={async () => { await api.del(`/api/auth/api-keys/${key.id}`); await loadKeys(); }}>
                        {t('common.delete')}
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  className="mt-2"
                  onClick={async () => {
                    try {
                      const response = await api.post<{ key: string }>('/api/auth/api-keys', { name: `key ${new Date().toISOString().slice(0, 10)}` });
                      setNewKey(response.key);
                      await loadKeys();
                    } catch (error) {
                      notify((error as Error).message, 'error');
                    }
                  }}
                >
                  + {t('settings.newKey')}
                </Button>
                {newKey && (
                  <div className="mt-2">
                    <p className="text-[11px] text-warn">{t('settings.keyOnce')}</p>
                    <CodeBlock text={newKey} maxHeight={80} />
                  </div>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'backups' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card
            title={t('settings.backups')}
            action={
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    await api.post('/api/backups', { kind: 'full' });
                    notify(t('toast.created'), 'ok');
                    await loadBackups();
                  }}
                >
                  {t('settings.createBackup')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const response = await api.get<unknown>('/api/admin/export');
                    const blob = new Blob([JSON.stringify(response, null, 2)], { type: 'application/json' });
                    const anchor = document.createElement('a');
                    anchor.href = URL.createObjectURL(blob);
                    anchor.download = `amin-studio-export-${new Date().toISOString().slice(0, 10)}.json`;
                    anchor.click();
                    URL.revokeObjectURL(anchor.href);
                  }}
                >
                  {t('settings.export')}
                </Button>
              </div>
            }
          >
            {backups.length === 0 ? (
              <EmptyState title={t('common.empty')} />
            ) : (
              <DataTable
                columns={['#', 'kind', 'size', 'created', '']}
                rows={backups.map((backup) => [
                  String(backup.id),
                  backup.kind,
                  `${Math.round(backup.size / 1024)} KB`,
                  new Date(backup.created_at).toLocaleString(lang === 'fa' ? 'fa-IR' : 'en-GB'),
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        const response = await api.post<{ restored: number }>(`/api/backups/${backup.id}/restore`, {});
                        notify(`${t('settings.restore')}: ${response.restored}`, 'ok');
                      } catch (error) {
                        notify((error as Error).message, 'error');
                      }
                    }}
                  >
                    {t('settings.restore')}
                  </Button>,
                ])}
              />
            )}
          </Card>

          <Card title={t('settings.health')}>
            {health ? (
              <ul className="space-y-1 text-[11px]">
                <li className="flex justify-between"><span>database</span><span className={health.db.ok ? 'text-ok' : 'text-danger'}>{health.db.ok ? `ok · ${health.db.ms}ms · ${health.db.tables} tables` : 'down'}</span></li>
                <li className="flex justify-between"><span>KV</span><span className={health.kv.ok ? 'text-ok' : 'text-muted'}>{health.kv.configured === false ? 'not configured' : health.kv.ok ? 'ok' : 'failing'}</span></li>
                <li className="flex justify-between"><span>R2</span><span className={health.r2.ok ? 'text-ok' : 'text-muted'}>{health.r2.configured === false ? 'not configured' : health.r2.ok ? 'ok' : 'failing'}</span></li>
                <li className="flex justify-between"><span>Workers AI</span><span className={health.ai ? 'text-ok' : 'text-muted'}>{health.ai ? 'bound' : 'not bound'}</span></li>
                <li className="flex justify-between"><span>token key source</span><span className="mono">{health.keySource}</span></li>
                <li className="flex justify-between"><span>version</span><span className="mono">{health.version}</span></li>
              </ul>
            ) : (
              <Spinner label={t('common.loading')} />
            )}
            {restored && <p className="mt-2 text-[11px] text-ok">{restored}</p>}
          </Card>
        </div>
      )}

      {tab === 'admin' && isAdmin && (
        <div className="space-y-3">
          <div className="grid gap-3 lg:grid-cols-2">
            <Card
              title={t('settings.audit')}
              action={
                <Button size="sm" variant="ghost" onClick={loadAudit}>
                  {t('common.refresh')}
                </Button>
              }
            >
              <div className="max-h-[300px] overflow-auto">
                <DataTable
                  columns={['action', 'target', 'when']}
                  rows={audit.map((entry) => [
                    <span className="mono text-[11px]">{entry.action}</span>,
                    <span className="mono text-[10px] text-muted">{entry.target}</span>,
                    new Date(entry.created_at).toLocaleTimeString(lang === 'fa' ? 'fa-IR' : 'en-GB'),
                  ])}
                  empty="—"
                />
              </div>
            </Card>

            <Card title={t('settings.plugins')}>
              <ul className="space-y-1.5">
                {plugins.map((plugin) => (
                  <li key={plugin.slug} className="flex items-center justify-between gap-2 rounded-lg border border-line/60 px-2 py-1.5 text-[11px]">
                    <span>
                      {plugin.name} <span className="mono text-muted">v{plugin.version}</span> {plugin.built_in ? <Badge>built-in</Badge> : null}
                    </span>
                    <Toggle
                      checked={Boolean(plugin.enabled)}
                      onChange={async (enabled) => {
                        await api.post(`/api/admin/plugins/${plugin.slug}/toggle`, { enabled });
                        await loadPlugins();
                      }}
                    />
                  </li>
                ))}
                {plugins.length === 0 && <li className="text-[11px] text-muted">—</li>}
              </ul>
              <div className="mt-3 flex items-center justify-between rounded-lg border border-line/60 p-2 text-[11px]">
                <span>{lang === 'fa' ? 'اجازه وبهوک خروجی' : 'Outbound webhooks'}</span>
                <Toggle
                  checked={aiEnabled}
                  onChange={async (enabled) => {
                    setAiEnabled(enabled);
                    try {
                      await api.put('/api/admin/settings', { settings: { 'webhooks.enabled': String(enabled) } });
                      notify(t('toast.saved'), 'ok');
                    } catch (error) {
                      notify((error as Error).message, 'error');
                    }
                  }}
                />
              </div>
            </Card>

            <Card title={t('settings.users')}>
              <DataTable
                columns={['email', 'name', 'role', '']}
                rows={users.map((entry) => [
                  <span className="mono text-[11px]">{entry.email}</span>,
                  entry.name,
                  <Badge tone={entry.role === 'owner' ? 'accent' : 'muted'}>{entry.role}</Badge>,
                  user?.role === 'owner' && entry.id !== user.id ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await api.patch(`/api/auth/users/${entry.id}`, { disabled: !entry.disabled });
                        await loadUsers();
                      }}
                    >
                      {entry.disabled ? 'enable' : 'disable'}
                    </Button>
                  ) : null,
                ])}
              />
              <div className="mt-2 flex items-end gap-2">
                <div className="flex-1">
                  <Label>{t('settings.newKey')}</Label>
                  <TextInput
                    value=""
                    placeholder={lang === 'fa' ? 'ایمیل کاربر جدید را در حساب کاربری خود بسازید' : 'create users with the API'}
                    onChange={() => undefined}
                  />
                </div>
              </div>
            </Card>

            <Card title={t('settings.maintenance')}>
              <p className="text-[11px] text-muted">
                {lang === 'fa'
                  ? 'حذف نشست‌های منقضی، اجراهای قدیمی و گزارش‌های بیش از ۹۰ روز. این کار روزانه هم به‌صورت خودکار اجرا می‌شود.'
                  : 'Removes expired sessions, old runs and audit rows older than 90 days. The same job runs automatically every day.'}
              </p>
              <Button
                className="mt-2"
                variant="danger"
                onClick={async () => {
                  try {
                    const response = await api.post<Record<string, number>>('/api/admin/maintenance/cleanup', {});
                    notify(JSON.stringify(response), 'ok');
                  } catch (error) {
                    notify((error as Error).message, 'error');
                  }
                }}
              >
                {t('settings.cleanup')}
              </Button>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
};

export default SettingsPage;
