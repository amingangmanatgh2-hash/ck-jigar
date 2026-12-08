/** Monaco workbench: several documents at once, split view, structural diff, JSON tree and the format actions. */
import { Suspense, lazy, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, EmptyState, Label, Select, Tabs, TextInput } from '../components/ui';

const CodeEditor = lazy(() => import('../components/Editor'));

type Doc = { id: string; name: string; format: string; body: string };

const SAMPLE: Doc = {
  id: 'doc-1',
  name: 'config.json',
  format: 'json',
  body: '{\n  "service": "api",\n  "port": 8080,\n  "tls": {\n    "enabled": true,\n    "minVersion": "1.2"\n  },\n  "origins": ["https://app.example.com"]\n}\n',
};

const TreeView = ({ value, name = 'root', depth = 0 }: { value: unknown; name?: string; depth?: number }) => {
  const [open, setOpen] = useState(depth < 2);
  const isObject = value !== null && typeof value === 'object';
  if (!isObject) {
    return (
      <div className="mono text-[11px]" style={{ paddingInlineStart: depth * 12 }}>
        <span className="text-muted">{name}: </span>
        <span className={typeof value === 'string' ? 'text-accent' : typeof value === 'number' ? 'text-warn' : 'text-ok'}>{JSON.stringify(value)}</span>
      </div>
    );
  }
  const entries = Array.isArray(value) ? value.map((entry, index) => [String(index), entry] as const) : Object.entries(value as Record<string, unknown>);
  return (
    <div className="mono text-[11px]" style={{ paddingInlineStart: depth * 12 }}>
      <button type="button" onClick={() => setOpen(!open)} className="text-text hover:text-accent">
        {open ? '▾' : '▸'} <span className="text-muted">{name}</span> {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
      </button>
      {open && entries.map(([key, entry]) => <TreeView key={key} name={key} value={entry} depth={depth + 1} />)}
    </div>
  );
};

export const WorkbenchPage = () => {
  const { t, notify, lang } = useApp();
  const [docs, setDocs] = useState<Doc[]>([SAMPLE]);
  const [activeId, setActiveId] = useState(SAMPLE.id);
  const [mode, setMode] = useState<'edit' | 'diff' | 'tree'>('edit');
  const [compareId, setCompareId] = useState<string>('');
  const [diff, setDiff] = useState<{ lines: { type: string; text: string; left?: number; right?: number }[]; added: number; removed: number; identical: boolean } | null>(null);
  const [format, setFormat] = useState('json');

  const active = docs.find((doc) => doc.id === activeId) ?? docs[0];
  const compare = docs.find((doc) => doc.id === compareId);

  const tree = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(active.format === 'jsonc' ? active.body.replace(/^\s*\/\/.*$/gm, '') : active.body) };
    } catch (error) {
      return { ok: false as const, error: (error as Error).message };
    }
  }, [active.body, active.format]);

  const update = (body: string) => setDocs(docs.map((doc) => (doc.id === active.id ? { ...doc, body } : doc)));

  const addTab = () => {
    const id = `doc-${Date.now()}`;
    setDocs([...docs, { id, name: `untitled-${docs.length + 1}.json`, format: 'json', body: '{}\n' }]);
    setActiveId(id);
  };

  const closeTab = (id: string) => {
    const next = docs.filter((doc) => doc.id !== id);
    setDocs(next.length ? next : [SAMPLE]);
    if (activeId === id) setActiveId(next[0]?.id ?? SAMPLE.id);
  };

  const runDiff = async () => {
    if (!compare) {
      notify(lang === 'fa' ? 'یک تب برای مقایسه انتخاب کنید' : 'choose a tab to compare with', 'error');
      return;
    }
    try {
      const response = await api.post<typeof diff>('/api/diff', { left: compare.body, right: active.body, format: active.format });
      setDiff(response);
      setMode('diff');
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const formatNow = async (how: 'pretty' | 'minify') => {
    try {
      const response = await api.post<{ ok: boolean; text: string; error?: string }>('/api/format', { format: active.format, text: active.body, mode: how });
      if (response.ok) update(response.text);
      else notify(response.error ?? 'failed', 'error');
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('workbench.title')}</h1>
          <p className="text-xs text-muted">{t('workbench.subtitle')}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={addTab}>
            + {t('workbench.newTab')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => formatNow('pretty')}>
            {t('studio.formatText')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => formatNow('minify')}>
            {t('studio.minify')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => window.open(`data:text/plain;charset=utf-8,${encodeURIComponent(active.body)}`, '_blank')}>
            {t('common.download')}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-1.5">
        {docs.map((doc) => (
          <div
            key={doc.id}
            className={`flex items-center gap-1.5 rounded-t-lg border border-b-0 px-2 py-1 text-[11px] ${doc.id === activeId ? 'border-accent/50 bg-surface text-accent' : 'border-line bg-ink/40 text-muted'}`}
          >
            <button type="button" onClick={() => setActiveId(doc.id)}>
              {doc.name}
            </button>
            <button type="button" className="text-muted hover:text-danger" onClick={() => closeTab(doc.id)}>
              ✕
            </button>
          </div>
        ))}
      </div>

      <Card className="!rounded-t-none">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-48">
              <Label>{t('common.name')}</Label>
              <TextInput value={active.name} onChange={(next) => setDocs(docs.map((doc) => (doc.id === active.id ? { ...doc, name: next } : doc)))} dir="ltr" />
            </div>
            <div className="w-32">
              <Label>{t('common.format')}</Label>
              <Select
                value={active.format}
                onChange={(next) => setDocs(docs.map((doc) => (doc.id === active.id ? { ...doc, format: next } : doc)))}
                options={['json', 'jsonc', 'yaml', 'toml', 'env', 'ini', 'xml', 'csv', 'nginx', 'dockerfile'].map((entry) => ({ value: entry, label: entry }))}
              />
            </div>
            <div className="w-40">
              <Label>{t('workbench.diff')}</Label>
              <Select value={compareId} onChange={setCompareId} options={[{ value: '', label: '—' }, ...docs.filter((doc) => doc.id !== active.id).map((doc) => ({ value: doc.id, label: doc.name }))]} />
            </div>
            <Button size="sm" onClick={runDiff}>
              {t('workbench.diff')}
            </Button>
          </div>
          <Tabs
            tabs={[
              { id: 'edit', label: t('workbench.text') },
              { id: 'diff', label: t('workbench.diff') },
              { id: 'tree', label: t('workbench.tree') },
            ]}
            active={mode}
            onChange={(id) => setMode(id as typeof mode)}
          />
        </div>

        {mode === 'edit' && (
          <Suspense fallback={<div className="h-[480px] animate-pulse rounded-lg border border-line bg-surface/40" />}>
            <CodeEditor value={active.body} language={active.format} onChange={update} height={480} />
          </Suspense>
        )}

        {mode === 'diff' && (
          <div className="space-y-2">
            {diff ? (
              <>
                <div className="flex gap-2">
                  <Badge tone="ok">+{diff.added} {t('workbench.added')}</Badge>
                  <Badge tone="danger">−{diff.removed} {t('workbench.removed')}</Badge>
                  {diff.identical && <Badge>{t('workbench.identical')}</Badge>}
                </div>
                <div className="mono max-h-[480px] overflow-auto rounded-lg border border-line bg-ink/70 p-2 text-[11.5px]">
                  {diff.lines.map((line, index) => (
                    <div
                      key={index}
                      className={`whitespace-pre-wrap px-1 ${line.type === 'add' ? 'bg-ok/10 text-ok' : line.type === 'del' ? 'bg-danger/10 text-danger' : 'text-text'}`}
                    >
                      <span className="me-2 inline-block w-8 text-end text-muted/60">{line.type === 'add' ? line.right : line.left}</span>
                      {line.type === 'add' ? '+ ' : line.type === 'del' ? '− ' : '  '}
                      {line.text}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <EmptyState title={t('workbench.diff')} hint={lang === 'fa' ? 'یک تب دیگر انتخاب کنید و مقایسه را بزنید.' : 'Pick another tab and press diff.'} />
            )}
          </div>
        )}

        {mode === 'tree' && (
          <div className="max-h-[480px] overflow-auto rounded-lg border border-line bg-ink/60 p-3">
            {tree.ok ? <TreeView value={tree.value} name={active.name} /> : <p className="text-[11px] text-danger">{tree.error}</p>}
          </div>
        )}

        <p className="mt-2 text-[11px] text-muted">
          {lang === 'fa'
            ? 'میان‌بر ذخیره: Ctrl/Cmd + S. مقایسه روی سرور محاسبه می‌شود (LCS واقعی) و ساختار JSON هم به‌صورت کلید‌به‌کلید گزارش می‌شود.'
            : 'Save shortcut: Ctrl/Cmd + S. Diff is computed server-side (real LCS) and JSON is also compared key by key.'}
        </p>
      </Card>
    </div>
  );
};

export default WorkbenchPage;
