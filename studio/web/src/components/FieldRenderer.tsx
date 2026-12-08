/** Draws a form from a `FieldSpec[]` — the same description the API uses to validate and generate. */
import { useState } from 'react';
import type { FieldSpec } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Label, Select, TextArea, TextInput, Toggle } from './ui';

type Props = {
  fields: FieldSpec[];
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
};

const isVisible = (field: FieldSpec, value: Record<string, unknown>): boolean => {
  const rule = field.visibleWhen;
  if (!rule) return true;
  const other = value[rule.key];
  if (rule.truthy) return Boolean(other);
  return JSON.stringify(other) === JSON.stringify(rule.equals);
};

const humaniseKey = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (char) => char.toUpperCase());

const RowEditor = ({ field, rows, onChange }: { field: FieldSpec; rows: Record<string, unknown>[]; onChange: (rows: Record<string, unknown>[]) => void }) => {
  const subFields = field.fields ?? [];
  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={index} className="rounded-lg border border-line/80 bg-ink/40 p-2">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] text-muted">
              {field.itemLabel ?? '#'} {index + 1}
            </span>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => onChange(rows.filter((_, position) => position !== index))}>
                ✕
              </Button>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {subFields.map((sub) => (
              <div key={sub.key}>
                <Label>{sub.label}</Label>
                <TextInput
                  value={String(row[sub.key] ?? sub.default ?? '')}
                  onChange={(next) => {
                    const copy = rows.map((entry, position) => (position === index ? { ...entry, [sub.key]: next } : entry));
                    onChange(copy);
                  }}
                />
              </div>
            ))}
          </div>
        </div>
      ))}
      <Button size="sm" variant="subtle" onClick={() => onChange([...rows, Object.fromEntries(subFields.map((sub) => [sub.key, sub.default ?? '']))])}>
        + {field.itemLabel ?? 'row'}
      </Button>
    </div>
  );
};

export const FieldRenderer = ({ fields, value, onChange }: Props) => {
  const { t } = useApp();
  const set = (key: string, next: unknown) => onChange({ ...value, [key]: next });

  return (
    <div className="grid gap-4">
      {fields.filter((field) => isVisible(field, value)).map((field) => {
        if (field.type === 'group') {
          return (
            <fieldset key={field.key} className="rounded-xl border border-line/70 p-3">
              <legend className="px-1 text-xs font-medium text-accent">{field.label}</legend>
              <FieldRenderer
                fields={field.fields ?? []}
                value={(value[field.key] as Record<string, unknown>) ?? {}}
                onChange={(next) => set(field.key, next)}
              />
            </fieldset>
          );
        }

        if (field.type === 'rows') {
          const rows = Array.isArray(value[field.key]) ? (value[field.key] as Record<string, unknown>[]) : [];
          return (
            <div key={field.key}>
              <Label hint={field.required ? <Badge tone="warn">{t('common.required')}</Badge> : null}>{field.label}</Label>
              <RowEditor field={field} rows={rows} onChange={(next) => set(field.key, next)} />
              {field.help && <p className="mt-1 text-[11px] text-muted/80">{field.help}</p>}
            </div>
          );
        }

        if (field.type === 'boolean') {
          return (
            <div key={field.key} className="flex items-center justify-between rounded-lg border border-line/70 px-3 py-2">
              <div>
                <p className="text-xs text-text">{field.label}</p>
                {field.help && <p className="text-[11px] text-muted/80">{field.help}</p>}
              </div>
              <Toggle checked={Boolean(value[field.key] ?? field.default)} onChange={(next) => set(field.key, next)} label={field.label} />
            </div>
          );
        }

        if (field.type === 'enum') {
          return (
            <div key={field.key}>
              <Label hint={field.required ? <Badge tone="warn">{t('common.required')}</Badge> : null}>{field.label}</Label>
              <Select
                value={String(value[field.key] ?? field.default ?? field.options?.[0]?.value ?? '')}
                onChange={(next) => set(field.key, next)}
                options={(field.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
              />
              {field.help && <p className="mt-1 text-[11px] text-muted/80">{field.help}</p>}
            </div>
          );
        }

        if (field.type === 'list') {
          const list = Array.isArray(value[field.key]) ? (value[field.key] as unknown[]).join(', ') : String(value[field.key] ?? '');
          return (
            <div key={field.key}>
              <Label hint={<span className="text-[10px] text-muted/70">comma separated</span>}>{field.label}</Label>
              <TextInput value={list} dir="ltr" placeholder={field.placeholder} onChange={(next) => set(field.key, next.split(',').map((entry) => entry.trim()).filter(Boolean))} />
              {field.help && <p className="mt-1 text-[11px] text-muted/80">{field.help}</p>}
            </div>
          );
        }

        if (field.type === 'text') {
          return (
            <div key={field.key}>
              <Label hint={field.required ? <Badge tone="warn">{t('common.required')}</Badge> : null}>{field.label}</Label>
              <TextArea mono dir="ltr" rows={4} value={String(value[field.key] ?? field.default ?? '')} placeholder={field.placeholder} onChange={(next) => set(field.key, next)} />
              {field.help && <p className="mt-1 text-[11px] text-muted/80">{field.help}</p>}
            </div>
          );
        }

        const numeric = field.type === 'number' || field.type === 'port';
        return (
          <div key={field.key}>
            <Label hint={field.required ? <Badge tone="warn">{t('common.required')}</Badge> : <span className="text-[10px] text-muted/60">{humaniseKey(field.key)}</span>}>
              {field.label}
            </Label>
            <TextInput
              dir="ltr"
              type={numeric ? 'number' : 'text'}
              placeholder={field.placeholder}
              value={String(value[field.key] ?? field.default ?? '')}
              onChange={(next) => set(field.key, numeric ? (next === '' ? '' : Number(next)) : next)}
            />
            {field.help && <p className="mt-1 text-[11px] text-muted/80">{field.help}</p>}
          </div>
        );
      })}
    </div>
  );
};

/** A collapsible section, used when a generator has more than a dozen fields. */
export const FormShell = ({ children, title, open: initial = true }: { children: React.ReactNode; title: string; open?: boolean }) => {
  const [open, setOpen] = useState(initial);
  return (
    <div className="rounded-xl border border-line/70">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-muted hover:text-text">
        <span>{title}</span>
        <span>{open ? '−' : '+'}</span>
      </button>
      {open && <div className="border-t border-line/60 p-3">{children}</div>}
    </div>
  );
};
