/** The small set of primitives every page shares: buttons, cards, inputs, badges, modals, toasts. */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { localiseNumber } from '../i18n';
import { useApp } from '../lib/state';

type ButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'ghost' | 'outline' | 'danger' | 'subtle';
  size?: 'sm' | 'md';
  disabled?: boolean;
  type?: 'button' | 'submit';
  title?: string;
  className?: string;
};

export const Button = ({ children, onClick, variant = 'outline', size = 'md', disabled, type = 'button', title, className = '' }: ButtonProps) => {
  const base = 'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60';
  const sizes = size === 'sm' ? 'text-xs px-2.5 py-1.5' : 'text-sm px-3.5 py-2';
  const variants: Record<string, string> = {
    primary: 'bg-accent text-ink hover:brightness-110 shadow-glow',
    outline: 'border border-line text-text hover:border-accent/60 hover:text-accent',
    ghost: 'text-muted hover:text-text hover:bg-surface',
    subtle: 'bg-surface border border-line text-muted hover:text-text',
    danger: 'border border-danger/50 text-danger hover:bg-danger/10',
  };
  return (
    <button type={type} title={title} onClick={onClick} disabled={disabled} className={`${base} ${sizes} ${variants[variant]} ${className}`}>
      {children}
    </button>
  );
};

export const Card = ({ children, className = '', title, action, subtitle }: { children?: ReactNode; className?: string; title?: ReactNode; action?: ReactNode; subtitle?: ReactNode }) => (
  <section className={`panel p-4 ${className}`}>
    {(title || action) && (
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          {title && <h2 className="text-sm font-semibold tracking-wide text-text">{title}</h2>}
          {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
        </div>
        {action}
      </header>
    )}
    {children}
  </section>
);

export const Badge = ({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ok' | 'warn' | 'danger' | 'accent' }) => {
  const tones: Record<string, string> = {
    muted: 'border-line text-muted',
    ok: 'border-ok/40 text-ok bg-ok/10',
    warn: 'border-warn/40 text-warn bg-warn/10',
    danger: 'border-danger/40 text-danger bg-danger/10',
    accent: 'border-accent/40 text-accent bg-accent/10',
  };
  return <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] leading-none ${tones[tone]}`}>{children}</span>;
};

export const Label = ({ children, hint }: { children: ReactNode; hint?: ReactNode }) => (
  <label className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-muted">
    <span>{children}</span>
    {hint}
  </label>
);

const fieldClass = 'w-full rounded-lg border border-line bg-ink/60 px-3 py-2 text-sm text-text placeholder:text-muted/60 focus:border-accent/70 focus:outline-none focus:ring-1 focus:ring-accent/40';

export const TextInput = ({ value, onChange, placeholder, type = 'text', dir, disabled }: { value: string; onChange: (value: string) => void; placeholder?: string; type?: string; dir?: 'rtl' | 'ltr'; disabled?: boolean }) => (
  <input className={fieldClass} type={type} value={value} disabled={disabled} dir={dir} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
);

export const TextArea = ({ value, onChange, placeholder, rows = 6, mono, dir }: { value: string; onChange: (value: string) => void; placeholder?: string; rows?: number; mono?: boolean; dir?: 'rtl' | 'ltr' }) => (
  <textarea className={`${fieldClass} ${mono ? 'mono text-xs' : ''}`} rows={rows} dir={dir} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
);

export const Select = ({ value, onChange, options, disabled }: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; disabled?: boolean }) => (
  <select className={fieldClass} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
    {options.map((option) => (
      <option key={option.value} value={option.value} className="bg-surface text-text">
        {option.label}
      </option>
    ))}
  </select>
);

export const Toggle = ({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label?: string }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${checked ? 'border-accent/60 bg-accent/30' : 'border-line bg-ink/70'}`}
  >
    <span className={`mx-0.5 h-4 w-4 rounded-full transition-transform ${checked ? 'bg-accent' : 'bg-muted/60'} ${checked ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'}`} />
    {label && <span className="sr-only">{label}</span>}
  </button>
);

export const Spinner = ({ label }: { label?: string }) => (
  <div className="flex items-center gap-2 text-xs text-muted">
    <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent/70 border-t-transparent" />
    {label}
  </div>
);

export const EmptyState = ({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) => (
  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line/80 px-6 py-10 text-center">
    <p className="text-sm text-muted">{title}</p>
    {hint && <p className="max-w-md text-xs text-muted/70">{hint}</p>}
    {action}
  </div>
);

export const Modal = ({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) => {
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose} aria-label={id}>
      <div className={`panel w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} max-h-[88vh] overflow-auto p-5 animate-rise`} onClick={(event) => event.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-muted hover:text-text" aria-label="close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export const Toasts = () => {
  const { toasts, dismiss } = useApp();
  return (
    <div className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((toast) => (
        <button
          key={toast.id}
          onClick={() => dismiss(toast.id)}
          className={`pointer-events-auto rounded-lg border px-4 py-2 text-xs shadow-lg backdrop-blur ${
            toast.kind === 'ok' ? 'border-ok/50 bg-ok/15 text-ok' : toast.kind === 'error' ? 'border-danger/50 bg-danger/15 text-danger' : 'border-line bg-surface text-text'
          }`}
        >
          {toast.message}
        </button>
      ))}
    </div>
  );
};

export const StatTile = ({ label, value, hint, tone = 'default' }: { label: string; value: number | string; hint?: string; tone?: 'default' | 'accent' }) => {
  const { lang } = useApp();
  const display = typeof value === 'number' ? localiseNumber(value, lang) : value;
  return (
    <div className={`rounded-xl border p-3 ${tone === 'accent' ? 'border-accent/30 bg-accent/5' : 'border-line bg-surface/60'}`}>
      <p className="text-[11px] uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{display}</p>
      {hint && <p className="text-[11px] text-muted/80">{hint}</p>}
    </div>
  );
};

export const Tabs = ({ tabs, active, onChange }: { tabs: { id: string; label: string; badge?: number }[]; active: string; onChange: (id: string) => void }) => (
  <div className="flex flex-wrap gap-1 rounded-lg border border-line bg-ink/40 p-1">
    {tabs.map((tab) => (
      <button
        key={tab.id}
        type="button"
        onClick={() => onChange(tab.id)}
        className={`rounded-md px-3 py-1.5 text-xs transition-colors ${active === tab.id ? 'bg-accent/15 text-accent' : 'text-muted hover:text-text'}`}
      >
        {tab.label}
        {typeof tab.badge === 'number' && tab.badge > 0 && <span className="ms-1.5 rounded bg-danger/20 px-1 text-[10px] text-danger">{tab.badge}</span>}
      </button>
    ))}
  </div>
);

export const CodeBlock = ({ text, maxHeight = 360 }: { text: string; maxHeight?: number }) => {
  const { notify, t } = useApp();
  return (
    <div className="relative rounded-lg border border-line bg-ink/80">
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            notify(t('common.copied'), 'ok');
          } catch {
            notify('clipboard blocked by the browser', 'error');
          }
        }}
        className="absolute end-2 top-2 rounded border border-line bg-surface/90 px-2 py-1 text-[11px] text-muted hover:text-text"
      >
        {t('common.copy')}
      </button>
      <pre className="mono overflow-auto p-3 pe-16 text-[11.5px] leading-relaxed text-text" style={{ maxHeight }}>
        {text}
      </pre>
    </div>
  );
};

export const DataTable = ({ columns, rows, empty }: { columns: string[]; rows: ReactNode[][]; empty?: string }) => (
  <div className="overflow-auto rounded-lg border border-line">
    <table className="w-full text-start text-xs">
      <thead className="bg-surface/70 text-muted">
        <tr>
          {columns.map((column) => (
            <th key={column} className="whitespace-nowrap px-3 py-2 text-start font-medium">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="px-3 py-6 text-center text-muted">
              {empty ?? '—'}
            </td>
          </tr>
        ) : (
          rows.map((row, index) => (
            <tr key={index} className="border-t border-line/60 hover:bg-surface/40">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-3 py-2 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  </div>
);

export const useAsync = <T,>(run: () => Promise<T>, deps: unknown[] = []) => {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(true);

  useEffect(() => {
    let alive = true;
    setPending(true);
    run()
      .then((value) => {
        if (alive) {
          setData(value);
          setError(null);
        }
      })
      .catch((failure: Error) => {
        if (alive) setError(failure.message);
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, pending, setData };
};
