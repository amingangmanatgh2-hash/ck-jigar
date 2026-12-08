/**
 * The visual builder: compose your own schema, drag fields to reorder, nest objects, add arrays and conditions,
 * then fill the generated form and export it as JSON, ENV or YAML.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, EmptyState, Label, Modal, Select, Tabs, TextArea, TextInput, Toggle } from '../components/ui';

type FieldType = 'string' | 'text' | 'number' | 'boolean' | 'enum' | 'array' | 'object';
type Field = {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  default?: unknown;
  options?: string[];
  pattern?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  itemType?: 'string' | 'number';
  fields?: Field[];
  visibleWhen?: { key: string; equals?: unknown; truthy?: boolean };
};

const newField = (index: number): Field => ({
  id: crypto.randomUUID(),
  key: `field${index}`,
  label: `Field ${index}`,
  type: 'string',
});

const defaultsFrom = (fields: Field[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.default !== undefined) out[field.key] = field.default;
    else if (field.type === 'boolean') out[field.key] = false;
    else if (field.type === 'array') out[field.key] = [];
    else if (field.type === 'object') out[field.key] = defaultsFrom(field.fields ?? []);
    else if (field.type === 'number') out[field.key] = field.min ?? 0;
    else out[field.key] = '';
  }
  return out;
};

const visible = (field: Field, values: Record<string, unknown>): boolean => {
  if (!field.visibleWhen) return true;
  const other = values[field.visibleWhen.key];
  if (field.visibleWhen.truthy) return Boolean(other);
  return JSON.stringify(other) === JSON.stringify(field.visibleWhen.equals);
};

const FieldEditor = ({
  fields,
  onChange,
  path,
}: {
  fields: Field[];
  onChange: (fields: Field[]) => void;
  path: number[];
}) => {
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const patch = (index: number, next: Partial<Field>) => onChange(fields.map((field, position) => (position === index ? { ...field, ...next } : field)));

  return (
    <div className="space-y-2">
      {fields.map((field, index) => (
        <div
          key={field.id}
          draggable
          onDragStart={() => setDragIndex(index)}
          onDragOver={(event) => event.preventDefault()}
          onDrop={() => {
            if (dragIndex === null || dragIndex === index) return;
            const copy = [...fields];
            const [moved] = copy.splice(dragIndex, 1);
            copy.splice(index, 0, moved);
            setDragIndex(null);
            onChange(copy);
          }}
          className="rounded-xl border border-line/70 bg-ink/40 p-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="cursor-grab select-none text-muted" title="drag">⠿</span>
            <div className="w-32">
              <TextInput value={field.key} onChange={(value) => patch(index, { key: value.replace(/[^A-Za-z0-9_.-]/g, '') })} dir="ltr" />
            </div>
            <div className="w-32">
              <TextInput value={field.label} onChange={(value) => patch(index, { label: value })} />
            </div>
            <div className="w-28">
              <Select
                value={field.type}
                onChange={(value) => patch(index, { type: value as FieldType, fields: value === 'object' ? [] : field.fields })}
                options={['string', 'text', 'number', 'boolean', 'enum', 'array', 'object'].map((type) => ({ value: type, label: type }))}
              />
            </div>
            <div className="flex items-center gap-1 text-[11px] text-muted">
              <Toggle checked={Boolean(field.required)} onChange={(next) => patch(index, { required: next })} />
              req
            </div>
            <div className="ms-auto flex gap-0.5">
              <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => {
                const copy = [...fields];
                [copy[index - 1], copy[index]] = [copy[index], copy[index - 1]];
                onChange(copy);
              }}>↑</Button>
              <Button size="sm" variant="ghost" disabled={index === fields.length - 1} onClick={() => {
                const copy = [...fields];
                [copy[index + 1], copy[index]] = [copy[index], copy[index + 1]];
                onChange(copy);
              }}>↓</Button>
              <Button size="sm" variant="ghost" onClick={() => onChange([...fields.slice(0, index + 1), { ...field, id: crypto.randomUUID(), key: `${field.key}_copy` }, ...fields.slice(index + 1)])}>⧉</Button>
              <Button size="sm" variant="ghost" onClick={() => onChange(fields.filter((_, position) => position !== index))}>✕</Button>
            </div>
          </div>

          <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
            {field.type === 'enum' && (
              <div className="sm:col-span-3">
                <Label>options (comma separated)</Label>
                <TextInput value={(field.options ?? []).join(', ')} onChange={(value) => patch(index, { options: value.split(',').map((entry) => entry.trim()).filter(Boolean) })} />
              </div>
            )}
            {(field.type === 'string' || field.type === 'text') && (
              <>
                <div>
                  <Label>pattern</Label>
                  <TextInput value={field.pattern ?? ''} onChange={(value) => patch(index, { pattern: value || undefined })} dir="ltr" placeholder="^[a-z]+$" />
                </div>
                <div>
                  <Label>max length</Label>
                  <TextInput value={field.maxLength ? String(field.maxLength) : ''} onChange={(value) => patch(index, { maxLength: value ? Number(value) : undefined })} dir="ltr" />
                </div>
              </>
            )}
            {field.type === 'number' && (
              <>
                <div>
                  <Label>min</Label>
                  <TextInput value={field.min !== undefined ? String(field.min) : ''} onChange={(value) => patch(index, { min: value ? Number(value) : undefined })} dir="ltr" />
                </div>
                <div>
                  <Label>max</Label>
                  <TextInput value={field.max !== undefined ? String(field.max) : ''} onChange={(value) => patch(index, { max: value ? Number(value) : undefined })} dir="ltr" />
                </div>
              </>
            )}
            {field.type === 'array' && (
              <div>
                <Label>item type</Label>
                <Select value={field.itemType ?? 'string'} onChange={(value) => patch(index, { itemType: value as 'string' | 'number' })} options={[{ value: 'string', label: 'string' }, { value: 'number', label: 'number' }]} />
              </div>
            )}
            <div className="sm:col-span-3">
              <Label>conditional (optional)</Label>
              <div className="flex gap-1.5">
                <TextInput value={field.visibleWhen?.key ?? ''} onChange={(value) => patch(index, { visibleWhen: value ? { ...field.visibleWhen, key: value } : undefined })} dir="ltr" placeholder="other key" />
                <Select
                  value={field.visibleWhen?.truthy ? 'truthy' : 'equals'}
                  onChange={(value) => patch(index, { visibleWhen: field.visibleWhen ? { ...field.visibleWhen, truthy: value === 'truthy' } : undefined })}
                  options={[{ value: 'equals', label: 'equals' }, { value: 'truthy', label: 'truthy' }]}
                />
                {!field.visibleWhen?.truthy && (
                  <TextInput
                    value={String(field.visibleWhen?.equals ?? '')}
                    onChange={(value) => patch(index, { visibleWhen: { ...(field.visibleWhen ?? { key: '' }), equals: value } })}
                    dir="ltr"
                    placeholder="value"
                  />
                )}
              </div>
            </div>
          </div>

          {(field.type === 'object' || (field.type === 'array' && false)) && (
            <div className="mt-2 border-s-2 border-accent/30 ps-2">
              <FieldEditor fields={field.fields ?? []} onChange={(next) => patch(index, { fields: next })} path={[...path, index]} />
              <Button size="sm" variant="subtle" className="mt-1" onClick={() => patch(index, { fields: [...(field.fields ?? []), newField((field.fields?.length ?? 0) + 1)] })}>
                + nested field
              </Button>
            </div>
          )}
        </div>
      ))}
      <Button size="sm" variant="subtle" onClick={() => onChange([...fields, newField(fields.length + 1)])}>
        + {`add field`}
      </Button>
    </div>
  );
};

export const BuilderPage = () => {
  const { t, notify, lang } = useApp();
  const [name, setName] = useState('my schema');
  const [fields, setFields] = useState<Field[]>([
    { id: 'f1', key: 'service', label: 'Service name', type: 'string', required: true, default: 'api' },
    { id: 'f2', key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, default: 8080 },
    { id: 'f3', key: 'tls', label: 'TLS', type: 'boolean', default: true },
    { id: 'f4', key: 'origins', label: 'Allowed origins', type: 'array', itemType: 'string' },
  ]);
  const [values, setValues] = useState<Record<string, unknown>>(() => defaultsFrom([]));
  const [exportFormat, setExportFormat] = useState<'json' | 'env' | 'yaml'>('json');
  const [output, setOutput] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('builder output');
  const [presets, setPresets] = useState<{ id: number; name: string; schema: unknown }[]>([]);

  useEffect(() => {
    setValues((current) => ({ ...defaultsFrom(fields), ...current }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(fields.map((field) => `${field.key}:${field.type}`))]);

  useEffect(() => {
    api
      .get<{ configurations: { id: number; name: string; format: string }[] }>('/api/configurations?q=builder')
      .then(async (response) => {
        const detail = await Promise.all(
          response.configurations.slice(0, 6).map(async (entry) => {
            const full = await api.get<{ configuration: { id: number; name: string; schema: unknown } }>(`/api/configurations/${entry.id}`);
            return { id: full.configuration.id, name: full.configuration.name, schema: full.configuration.schema };
          }),
        );
        setPresets(detail.filter((entry) => entry.schema));
      })
      .catch(() => undefined);
  }, []);

  const cleanse = (list: Field[]): unknown[] =>
    list.map((field) => ({
      id: field.id,
      key: field.key,
      label: field.label,
      type: field.type,
      ...(field.required ? { required: true } : {}),
      ...(field.default !== undefined ? { default: field.default } : {}),
      ...(field.options?.length ? { options: field.options } : {}),
      ...(field.pattern ? { pattern: field.pattern } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {}),
      ...(field.maxLength ? { maxLength: field.maxLength } : {}),
      ...(field.itemType ? { itemType: field.itemType } : {}),
      ...(field.fields?.length ? { fields: cleanse(field.fields) } : {}),
      ...(field.visibleWhen?.key ? { visibleWhen: field.visibleWhen } : {}),
    }));

  const serialise = (format: string): string => {
    if (format === 'json') return JSON.stringify(values, null, 2);
    if (format === 'yaml') return toYaml(values);
    return Object.entries(values)
      .map(([key, value]) => `${key.toUpperCase()}=${Array.isArray(value) ? value.join(',') : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')}`)
      .join('\n');
  };

  const toYaml = (value: unknown, indent = 0): string => {
    const pad = ' '.repeat(indent);
    if (Array.isArray(value)) return value.map((entry) => `${pad}- ${typeof entry === 'object' ? JSON.stringify(entry) : String(entry)}`).join('\n');
    if (value && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>)
        .map(([key, entry]) => (entry && typeof entry === 'object' ? `${pad}${key}:\n${toYaml(entry, indent + 2)}` : `${pad}${key}: ${String(entry ?? '')}`))
        .join('\n');
    }
    return `${pad}${String(value)}`;
  };

  useEffect(() => {
    setOutput(serialise(exportFormat));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, exportFormat]);

  const issues = useMemo(() => {
    const out: string[] = [];
    const walk = (list: Field[], scope: Record<string, unknown>, prefix = '') => {
      for (const field of list) {
        if (!visible(field, scope)) continue;
        const value = scope[field.key];
        if (field.required && (value === '' || value === undefined || value === null || (Array.isArray(value) && value.length === 0))) out.push(`${prefix}${field.key}: required`);
        if (field.type === 'number' && value !== '' && value !== undefined) {
          const numeric = Number(value);
          if (field.min !== undefined && numeric < field.min) out.push(`${prefix}${field.key}: < ${field.min}`);
          if (field.max !== undefined && numeric > field.max) out.push(`${prefix}${field.key}: > ${field.max}`);
        }
        if (field.type === 'enum' && value && !(field.options ?? []).includes(String(value))) out.push(`${prefix}${field.key}: not an option`);
        if (field.pattern && typeof value === 'string' && value && !new RegExp(field.pattern).test(value)) out.push(`${prefix}${field.key}: pattern`);
        if (field.fields?.length && value && typeof value === 'object') walk(field.fields, value as Record<string, unknown>, `${prefix}${field.key}.`);
      }
    };
    walk(fields, values);
    return out;
  }, [fields, values]);

  const renderValue = (field: Field, values: Record<string, unknown>, onChange: (next: Record<string, unknown>) => void, prefix = '') => {
    const value = values[field.key];
    const set = (next: unknown) => onChange({ ...values, [field.key]: next });
    if (!visible(field, values)) return null;
    if (field.type === 'object') {
      return (
        <fieldset key={field.id} className="rounded-lg border border-line/60 p-2">
          <legend className="px-1 text-[11px] text-accent">{field.label}</legend>
          <div className="grid gap-2">
            {(field.fields ?? []).map((sub) => renderValue(sub, (value as Record<string, unknown>) ?? {}, set, `${prefix}${field.key}.`))}
          </div>
        </fieldset>
      );
    }
    if (field.type === 'boolean') {
      return (
        <div key={field.id} className="flex items-center justify-between gap-2 rounded border border-line/60 px-2 py-1.5">
          <span className="text-xs">{field.label}</span>
          <Toggle checked={Boolean(value)} onChange={set} />
        </div>
      );
    }
    if (field.type === 'array') {
      const list = Array.isArray(value) ? (value as unknown[]) : [];
      return (
        <div key={field.id}>
          <Label>{field.label}</Label>
          <TextInput value={list.join(', ')} dir="ltr" onChange={(next) => set(next.split(',').map((entry) => entry.trim()).filter(Boolean))} />
        </div>
      );
    }
    if (field.type === 'enum') {
      return (
        <div key={field.id}>
          <Label>{field.label}</Label>
          <Select value={String(value ?? '')} onChange={set} options={(field.options ?? []).map((option) => ({ value: option, label: option }))} />
        </div>
      );
    }
    if (field.type === 'text') {
      return (
        <div key={field.id}>
          <Label>{field.label}</Label>
          <TextArea mono rows={3} value={String(value ?? '')} onChange={set} />
        </div>
      );
    }
    return (
      <div key={field.id}>
        <Label>{field.label}</Label>
        <TextInput
          dir={field.type === 'number' ? 'ltr' : undefined}
          type={field.type === 'number' ? 'number' : 'text'}
          value={String(value ?? '')}
          onChange={(next) => set(field.type === 'number' ? Number(next) : next)}
        />
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('builder.title')}</h1>
          <p className="text-xs text-muted">{t('builder.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => setSaveOpen(true)}>{t('common.save')}</Button>
        </div>
      </header>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card title={t('builder.rootFields')} subtitle={`${fields.length} fields`}>
          <Label>{t('builder.schemaName')}</Label>
          <TextInput value={name} onChange={setName} />
          <div className="mt-3">
            <FieldEditor fields={fields} onChange={setFields} path={[]} />
          </div>
          {presets.length > 0 && (
            <div className="mt-3">
              <Label>{t('builder.loadPreset')}</Label>
              <Select
                value=""
                onChange={(value) => {
                  const preset = presets.find((entry) => String(entry.id) === value);
                  if (!preset) return;
                  try {
                    const schema = preset.schema as { fields: Field[] };
                    setFields(schema.fields.map((field) => ({ ...field, id: crypto.randomUUID() })));
                    notify(`${t('builder.loadPreset')}: ${preset.name}`, 'ok');
                  } catch {
                    notify('preset could not be read', 'error');
                  }
                }}
                options={[{ value: '', label: '—' }, ...presets.map((preset) => ({ value: String(preset.id), label: preset.name }))]}
              />
            </div>
          )}
        </Card>

        <div className="space-y-3">
          <Card title={t('common.preview')} action={<Badge tone={issues.length ? 'warn' : 'ok'}>{issues.length ? `${issues.length} issues` : t('builder.valid')}</Badge>}>
            <div className="grid max-h-[300px] gap-2 overflow-auto pe-1">{fields.map((field) => renderValue(field, values, setValues))}</div>
            {issues.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-[11px] text-warn">
                {issues.map((issue) => (
                  <li key={issue}>→ {issue}</li>
                ))}
              </ul>
            )}
          </Card>

          <Card title={t('builder.example')} action={<Tabs tabs={[{ id: 'json', label: 'JSON' }, { id: 'yaml', label: 'YAML' }, { id: 'env', label: 'ENV' }]} active={exportFormat} onChange={(id) => setExportFormat(id as typeof exportFormat)} />}>
            <CodeBlock text={output} maxHeight={260} />
          </Card>
        </div>
      </div>

      <Modal open={saveOpen} onClose={() => setSaveOpen(false)} title={t('common.save')}>
        <div className="space-y-3">
          <Label>{t('common.name')}</Label>
          <TextInput value={saveName} onChange={setSaveName} />
          <p className="text-[11px] text-muted">
            {lang === 'fa' ? 'شِما همراه پیکربندی ذخیره می‌شود تا بعداً به‌عنوان پیش‌فرض بارگذاری شود.' : 'The schema is stored with the configuration so it can be loaded again as a preset.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                try {
                  await api.post('/api/configurations', {
                    name: `${saveName} (builder)`,
                    format: exportFormat,
                    body: output,
                    source: 'builder',
                    schema: { name, fields: cleanse(fields) },
                  });
                  notify(t('toast.saved'), 'ok');
                  setSaveOpen(false);
                } catch (error) {
                  notify((error as Error).message, 'error');
                }
              }}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Modal>

      {fields.length === 0 && <EmptyState title={t('builder.addField')} />}
    </div>
  );
};

export default BuilderPage;
