/** A thin, lazy wrapper around Monaco so the dashboard never pays for the editor bundle. */
import { useEffect, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { monacoLanguage } from '../lib/monaco';

type Props = {
  value: string;
  language?: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  height?: number | string;
  onSave?: () => void;
};

export const CodeEditor = ({ value, language = 'json', onChange, readOnly, height = 420, onSave }: Props) => {
  const [theme, setTheme] = useState<'acs-dark' | 'acs-light'>('acs-dark');

  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.theme === 'arctic' ? 'acs-light' : 'acs-dark');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const onMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSave?.());
  };

  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <Editor
        height={typeof height === 'number' ? `${height}px` : height}
        language={monacoLanguage(language)}
        theme={theme}
        value={value}
        onChange={(next) => onChange?.(next ?? '')}
        onMount={onMount}
        loading={<div className="flex h-full items-center justify-center text-xs text-muted">loading editor…</div>}
        options={{
          readOnly,
          minimap: { enabled: false },
          fontFamily: "'JetBrains Mono', ui-monospace, monospace",
          fontSize: 12.5,
          lineNumbers: 'on',
          renderLineHighlight: 'line',
          scrollBeyondLastLine: false,
          smoothScrolling: true,
          tabSize: 2,
          wordWrap: 'on',
          automaticLayout: true,
          padding: { top: 10, bottom: 10 },
          scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
          fixedOverflowWidgets: true,
        }}
      />
    </div>
  );
};

export default CodeEditor;
