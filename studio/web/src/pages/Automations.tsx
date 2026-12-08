/** Automations: the scheduler, the signed webhook and the run log a person can actually audit. */
import { useEffect, useState } from 'react';
import { api, type Automation } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, DataTable, EmptyState, Label, Modal, Select, Spinner, TextArea, TextInput } from '../components/ui';

type ActionRow = { type: string; format?: string; text?: string; label?: string; keepRuns?: number; message?: string; url?: string };

const ACTION_FIELDS: Record<string, string[]> = {
  validate: ['format', 'text'],
  snapshot: ['label'],
  cleanup: ['keepRuns'],
  notify: ['message'],
  webhook: ['url'],
};

export const AutomationsPage = () => {
  const { t, notify, lang } = useApp();
  const [items, setItems] = useState<Automation[]>([]);
  const [pending, setPending] = useState(true);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('manual');
  const [cron, setCron] = useState('0 3 * * *');
  const [actions, setActions] = useState<ActionRow[]>([{ type: 'notify', message: 'scheduled run' }]);
  const [runs, setRuns] = useState<Record<number, { id: number; status: string; output: unknown; started_at: number; finished_at: number | null }[]>>({});
  const [expanded, setExpanded] = useState<number | null>(null);

  const load = async () => {
    setPending(true);
    try {
      const response = await api.get<{ automations: Automation[] }>('/api/automations');
      setItems(response.automations);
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

  const create = async () => {
    try {
      await api.post('/api/automations', { name, trigger, cron, actions });
      notify(t('toast.created'), 'ok');
      setOpen(false);
      setName('');
      setActions([{ type: 'notify', message: 'scheduled run' }]);
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const run = async (automation: Automation) => {
    try {
      const response = await api.post<{ status: string }>(`/api/automations/${automation.id}/run`, { payload: {} });
      notify(`${automation.name}: ${response.status}`, response.status === 'success' ? 'ok' : 'error');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const showRuns = async (automation: Automation) => {
    if (expanded === automation.id) {
      setExpanded(null);
      return;
    }
    try {
      const response = await api.get<{ runs: { id: number; status: string; output: unknown; started_at: number; finished_at: number | null }[] }>(`/api/automations/${automation.id}/runs`);
      setRuns((current) => ({ ...current, [automation.id]: response.runs }));
      setExpanded(automation.id);
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('automations.title')}</h1>
          <p className="text-xs text-muted">{t('automations.subtitle')}</p>
        </div>
        <Button variant="primary" onClick={() => setOpen(true)}>
          + {t('automations.new')}
        </Button>
      </header>

      {pending ? (
        <Spinner label={t('common.loading')} />
      ) : items.length === 0 ? (
        <EmptyState
          title={t('common.empty')}
          hint={lang === 'fa' ? 'مثلاً هر شب ساعت ۳ یک پشتیبان بگیرید و اگر خطا بود وبهوک بفرستید.' : 'For example: snapshot every night at 03:00 and call a webhook when it fails.'}
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {items.map((automation) => (
            <Card
              key={automation.id}
              title={automation.name}
              subtitle={automation.trigger === 'schedule' ? `${automation.cron} · ${automation.description}` : automation.trigger}
              action={<Badge tone={automation.enabled ? 'ok' : 'muted'}>{automation.enabled ? 'enabled' : 'paused'}</Badge>}
            >
              <div className="space-y-2 text-[11px]">
                <div className="flex flex-wrap gap-1">
                  {automation.actions.map((action, index) => (
                    <Badge key={index} tone="accent">{action.type}</Badge>
                  ))}
                </div>

                {automation.nextRuns.length > 0 && (
                  <div>
                    <p className="text-muted">{t('automations.nextRuns')}</p>
                    <p className="mono">{automation.nextRuns.map((entry) => new Date(entry).toISOString().slice(5, 16).replace('T', ' ')).join('  ·  ')}</p>
                  </div>
                )}

                {automation.webhookSecret && (
                  <div className="rounded-lg border border-line/70 bg-ink/40 p-2">
                    <p className="text-muted">{t('automations.webhookUrl')}</p>
                    <p className="mono break-all">{`/api/webhooks/${automation.id}`}</p>
                    <p className="mt-1 text-muted">{t('automations.webhookSecret')}</p>
                    <p className="mono break-all text-accent/90">{automation.webhookSecret}</p>
                    <p className="mt-1 text-[10px] text-muted/80">
                      {lang === 'fa' ? 'سرآیند X-Studio-Signature: sha256=<hmac>' : 'Header X-Studio-Signature: sha256=<hmac>'}
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button size="sm" onClick={() => run(automation)}>
                    {t('automations.runNow')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => showRuns(automation)}>
                    {t('automations.runs')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await api.patch(`/api/automations/${automation.id}`, { enabled: !automation.enabled });
                      await load();
                    }}
                  >
                    {automation.enabled ? 'pause' : 'resume'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      if (!window.confirm(t('common.confirmDelete'))) return;
                      await api.del(`/api/automations/${automation.id}`);
                      await load();
                    }}
                  >
                    {t('common.delete')}
                  </Button>
                </div>

                {expanded === automation.id && (
                  <div className="mt-2">
                    <DataTable
                      columns={['#', 'status', 'started', 'output']}
                      rows={(runs[automation.id] ?? []).map((entry) => [
                        String(entry.id),
                        <Badge tone={entry.status === 'success' ? 'ok' : entry.status === 'rejected' ? 'danger' : 'warn'}>{entry.status}</Badge>,
                        new Date(entry.started_at).toLocaleString(lang === 'fa' ? 'fa-IR' : 'en-GB'),
                        <span className="mono max-w-[240px] truncate text-[10px]">{JSON.stringify(entry.output).slice(0, 120)}</span>,
                      ])}
                      empty={lang === 'fa' ? 'اجرایی ثبت نشده' : 'no runs yet'}
                    />
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={t('automations.new')} wide>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label>{t('common.name')}</Label>
              <TextInput value={name} onChange={setName} placeholder="nightly snapshot" />
            </div>
            <div>
              <Label>{t('automations.trigger')}</Label>
              <Select value={trigger} onChange={setTrigger} options={['manual', 'schedule', 'webhook', 'change'].map((value) => ({ value, label: value }))} />
            </div>
            {trigger === 'schedule' && (
              <div>
                <Label hint={<span className="mono text-[10px] text-muted/70">UTC</span>}>{t('automations.cron')}</Label>
                <TextInput value={cron} onChange={setCron} dir="ltr" />
              </div>
            )}
          </div>

          <div>
            <Label>{t('automations.actions')}</Label>
            <div className="space-y-2">
              {actions.map((action, index) => (
                <div key={index} className="rounded-lg border border-line/70 bg-ink/40 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <Select
                      value={action.type}
                      onChange={(next) => setActions(actions.map((entry, position) => (position === index ? { type: next } : entry)))}
                      options={Object.keys(ACTION_FIELDS).map((type) => ({ value: type, label: type }))}
                    />
                    <Button size="sm" variant="ghost" onClick={() => setActions(actions.filter((_, position) => position !== index))}>
                      ✕
                    </Button>
                  </div>
                  <div className="mt-2 grid gap-2">
                    {(ACTION_FIELDS[action.type] ?? []).map((field) => (
                      <div key={field}>
                        <Label>{field}</Label>
                        {field === 'text' ? (
                          <TextArea mono dir="ltr" rows={3} value={String(action.text ?? '')} onChange={(next) => setActions(actions.map((entry, position) => (position === index ? { ...entry, text: next } : entry)))} />
                        ) : (
                          <TextInput
                            dir={field === 'message' || field === 'label' ? undefined : 'ltr'}
                            value={String((action as Record<string, unknown>)[field] ?? '')}
                            onChange={(next) =>
                              setActions(actions.map((entry, position) => (position === index ? { ...entry, [field]: field === 'keepRuns' ? Number(next) : next } : entry)))
                            }
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <Button size="sm" variant="subtle" onClick={() => setActions([...actions, { type: 'notify', message: '' }])}>
                + action
              </Button>
            </div>
          </div>

          {trigger === 'webhook' && (
            <p className="rounded-lg border border-line/70 bg-ink/40 p-2 text-[11px] text-muted">
              {lang === 'fa'
                ? 'پس از ساخت، کلید امضا نمایش داده می‌شود. امضا روی بدنه خام با HMAC-SHA256 محاسبه می‌شود؛ اگر X-Studio-Timestamp بفرستید، پنجره ۵ دقیقه‌ای هم بررسی می‌شود.'
                : 'After creation the signing secret is shown. The signature is HMAC-SHA256 over the raw body; send X-Studio-Timestamp to enable the 5-minute replay window.'}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!name.trim() || actions.length === 0} onClick={create}>
              {t('common.create')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default AutomationsPage;
