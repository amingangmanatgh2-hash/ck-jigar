/** Config studio: pick one of the 28 formats, fill the form, read the file, validate it, convert it, save it. */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { api, type FieldSpec, type FormatEntry, type Report } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, EmptyState, Label, Select, Spinner, TextInput, Tabs } from '../components/ui';
import { FieldRenderer } from '../components/FieldRenderer';

const CodeEditor = lazy(() => import('../components/Editor'));

const severityTone = (level: string): 'danger' | 'warn' | 'muted' | 'accent' =>
  level === 'error' ? 'danger' : level === 'security' ? 'danger' : level === 'warning' ? 'warn' : 'accent';

export const StudioPage = () => {
  const { t, notify, lang } = useApp();
  const [formats, setFormats] = useState<FormatEntry[]>([]);
  const [selected, setSelected] = useState<string>('nginx');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [text, setText] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [issues, setIssues] = useState<{ path: string; message: string; level: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [convertTo, setConvertTo] = useState('yaml');
  const [pane, setPane] = useState<'output' | 'findings'>('output');
  const [saveName, setSaveName] = useState('');

  const entry = useMemo(() => formats.find((format) => format.id === selected), [formats, selected]);

  useEffect(() => {
    api.get<{ formats: FormatEntry[] }>('/api/formats').then((response) => setFormats(response.formats)).catch((error) => notify(error.message, 'error'));
  }, [notify]);

  // loading a format pulls its defaults so the form is never empty
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    api
      .get<{ defaults: Record<string, unknown> | null }>(`/api/formats/${selected}`)
      .then((response) => {
        if (!alive) return;
        if (response.defaults) {
          setValues(response.defaults);
          void generate(selected, response.defaults);
        } else {
          setValues({});
          setReport(null);
          setText(selected === 'json' ? '{\n  "service": "api",\n  "port": 8080\n}\n' : '');
        }
      })
      .catch((error) => notify(error.message, 'error'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const generate = async (formatId: string, input: Record<string, unknown>) => {
    setBusy(true);
    try {
      const response = await api.post<{ text: string; issues: { path: string; message: string; level: string }[]; report: Report | null }>('/api/generate', {
        format: formatId,
        input,
      });
      setText(response.text);
      setIssues(response.issues ?? []);
      setReport(response.report ?? null);
    } catch (error) {
      const failure = error as { message: string };
      notify(failure.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const validate = async () => {
    setBusy(true);
    try {
      const response = await api.post<Report>('/api/validate', { format: selected, text });
      setReport(response);
      setPane('findings');
      notify(response.summary, response.ok ? 'ok' : 'error');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const convert = async () => {
    setBusy(true);
    try {
      const response = await api.post<{ text: string }>('/api/convert', { from: selected, to: convertTo, text });
      setSelected(convertTo);
      setText(response.text);
      notify(`${selected} → ${convertTo}`, 'ok');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const formatNow = async (mode: 'pretty' | 'minify') => {
    try {
      const response = await api.post<{ ok: boolean; text: string; error?: string }>('/api/format', { format: selected, text, mode });
      if (response.ok) setText(response.text);
      else notify(response.error ?? 'could not format', 'error');
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const save = async () => {
    try {
      const name = saveName.trim() || `${entry?.label ?? selected} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
      await api.post('/api/configurations', { name, format: selected, body: text, source: entry?.kind === 'generator' ? 'generator' : 'editor' });
      notify(`${t('toast.created')}: ${name}`, 'ok');
      setSaveName('');
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const download = () => {
    const extension: Record<string, string> = { yaml: 'yml', env: 'env', properties: 'properties', dockerfile: 'Dockerfile', nginx: 'conf', caddy: 'Caddyfile', markdown: 'md', terraform: 'tf', systemd: 'service' };
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = `${entry?.id ?? 'config'}.${extension[selected] ?? 'txt'}`;
    anchor.click();
    URL.revokeObjectURL(anchor.href);
  };

  const groups = useMemo(() => {
    const filtered = formats.filter((format) => !filter || `${format.label} ${format.id} ${format.description}`.toLowerCase().includes(filter.toLowerCase()));
    const order: FormatEntry['group'][] = ['data', 'infra', 'cloudflare', 'docs'];
    return order.map((group) => ({ group, items: filtered.filter((format) => format.group === group) })).filter((bucket) => bucket.items.length > 0);
  }, [formats, filter]);

  const groupLabel: Record<string, string> = { data: 'Data', infra: 'Infrastructure', cloudflare: 'Cloudflare', docs: 'Docs' };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('studio.title')}</h1>
          <p className="text-xs text-muted">{t('studio.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="accent">{formats.length} formats</Badge>
          {busy && <Spinner />}
        </div>
      </header>

      <div className="grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
        <div className="space-y-3">
          <Card title={t('studio.pick')}>
            <TextInput value={filter} onChange={setFilter} placeholder={t('common.search')} />
            <div className="mt-2 max-h-[280px] space-y-3 overflow-auto pe-1">
              {groups.map((bucket) => (
                <div key={bucket.group}>
                  <p className="mb-1 text-[10px] uppercase tracking-wider text-muted/70">{groupLabel[bucket.group]}</p>
                  <div className="space-y-0.5">
                    {bucket.items.map((format) => (
                      <button
                        key={format.id}
                        type="button"
                        onClick={() => setSelected(format.id)}
                        className={`w-full rounded-md px-2 py-1.5 text-start text-xs transition-colors ${selected === format.id ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-surface hover:text-text'}`}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate">{format.label}</span>
                          <span className="shrink-0 font-mono text-[10px] opacity-60">{format.language}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {entry && (
            <Card title={entry.kind === 'generator' ? t('studio.form') : `${entry.language} document`} subtitle={entry.description}>
              {entry.kind === 'generator' && entry.fields ? (
                <div className="space-y-3">
                  <FieldRenderer
                    fields={entry.fields as FieldSpec[]}
                    value={values}
                    onChange={(next) => {
                      setValues(next);
                      void generate(selected, next);
                    }}
                  />
                  {issues.length > 0 && (
                    <div className="rounded-lg border border-warn/40 bg-warn/10 p-2 text-[11px] text-warn">
                      {issues.map((issue) => (
                        <p key={issue.path}>
                          <span className="mono">{issue.path}</span>: {issue.message}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-muted">
                  {lang === 'fa'
                    ? 'این قالب متنی است: در ویرایشگر سمت مقابل بنویسید یا بچسبانید، سپس اعتبارسنجی کنید.'
                    : 'This format is textual: write or paste in the editor on the right, then validate.'}
                </p>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-3">
          <Card
            title={`${t('studio.output')} · ${entry?.label ?? selected}`}
            action={
              <div className="flex flex-wrap items-center gap-1.5">
                {entry?.kind === 'generator' && (
                  <Button size="sm" variant="primary" onClick={() => generate(selected, values)}>
                    {t('studio.generate')}
                  </Button>
                )}
                <Button size="sm" onClick={validate}>
                  {t('studio.validate')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => formatNow('pretty')}>
                  {t('studio.formatText')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => formatNow('minify')}>
                  {t('studio.minify')}
                </Button>
                <Button size="sm" variant="ghost" onClick={download}>
                  {t('common.download')}
                </Button>
              </div>
            }
          >
            <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
              <span>{text.split('\n').length} {t('studio.lines')}</span>
              <span>·</span>
              <span>{new Blob([text]).size} {t('studio.bytes')}</span>
              {report && (
                <>
                  <span>·</span>
                  <Badge tone={report.ok ? 'ok' : 'danger'}>{t('studio.score')} {report.score}</Badge>
                  <Badge tone={report.counts.security ? 'danger' : 'muted'}>{report.counts.security} security</Badge>
                  <Badge tone={report.counts.warning ? 'warn' : 'muted'}>{report.counts.warning} warnings</Badge>
                </>
              )}
            </div>
            <Suspense fallback={<div className="h-[420px] animate-pulse rounded-lg border border-line bg-surface/40" />}>
              <CodeEditor value={text} language={entry?.language ?? 'json'} onChange={setText} height={420} onSave={save} />
            </Suspense>
          </Card>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card title={t('studio.convertTo')}>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Label>{t('common.format')}</Label>
                  <Select
                    value={convertTo}
                    onChange={setConvertTo}
                    options={formats.map((format) => ({ value: format.id, label: `${format.label} (${format.kind === 'data' ? 'data' : 'generator'})` }))}
                  />
                </div>
                <Button onClick={convert}>{t('studio.convert')}</Button>
              </div>
              <p className="mt-2 text-[11px] text-muted">
                {lang === 'fa'
                  ? 'تبدیل واقعی است: سند خوانده می‌شود و دوباره نوشته می‌شود. اگر تبدیل معنا نداشته باشد، خطا می‌گوید چرا.'
                  : 'Conversions are real: the document is parsed then re-serialised. When a conversion cannot make sense, the error says why.'}
              </p>
            </Card>

            <Card title={t('studio.saveConfig')}>
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Label>{t('common.name')}</Label>
                  <TextInput value={saveName} onChange={setSaveName} placeholder={entry?.label ?? ''} />
                </div>
                <Button variant="primary" onClick={save}>
                  {t('common.save')}
                </Button>
              </div>
              <p className="mt-2 text-[11px] text-muted">
                {lang === 'fa' ? 'نسخه اول ساخته می‌شود و از این پس هر ویرایش یک نسخه تازه می‌سازد.' : 'A first version is created; every later edit writes a new version.'}
              </p>
            </Card>
          </div>

          <Card
            title={t('studio.findings')}
            action={
              <Tabs
                tabs={[
                  { id: 'findings', label: t('studio.findings'), badge: report?.findings.length },
                  { id: 'output', label: t('common.result') },
                ]}
                active={pane}
                onChange={(id) => setPane(id as 'output' | 'findings')}
              />
            }
          >
            {pane === 'findings' ? (
              !report ? (
                <EmptyState title={t('studio.validate')} hint={lang === 'fa' ? 'دکمه اعتبارسنجی را بزنید تا بررسی واقعی اجرا شود.' : 'Run validate to get a real report.'} />
              ) : report.findings.length === 0 ? (
                <div className="rounded-lg border border-ok/40 bg-ok/10 p-3 text-xs text-ok">
                  {t('studio.noFindings')} — score {report.score}/100
                </div>
              ) : (
                <ul className="space-y-2">
                  {report.findings.map((finding, index) => (
                    <li key={`${finding.id}-${index}`} className="rounded-lg border border-line/70 bg-ink/40 p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={severityTone(finding.level)}>{finding.level}</Badge>
                        {finding.line && <span className="mono text-[10px] text-muted">line {finding.line}</span>}
                        <span className="text-xs text-text">{finding.message}</span>
                      </div>
                      {finding.detail && <p className="mt-1 text-[11px] text-muted">{finding.detail}</p>}
                      {finding.fix && <p className="mt-1 text-[11px] text-accent/90">→ {finding.fix}</p>}
                    </li>
                  ))}
                </ul>
              )
            ) : report ? (
              <CodeBlock text={JSON.stringify({ format: report.format, ok: report.ok, score: report.score, counts: report.counts, syntax: report.syntax }, null, 2)} maxHeight={280} />
            ) : (
              <EmptyState title={t('common.empty')} />
            )}
          </Card>
        </div>
      </div>
    </div>
  );
};

export default StudioPage;
