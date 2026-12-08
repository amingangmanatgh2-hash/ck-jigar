/** Monaco, bundled locally: no CDN, no surprise network calls, and it works inside a sandboxed preview. */
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/editor.all.js';
import 'monaco-editor/esm/vs/language/json/monaco.contribution';
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution';
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution';
import 'monaco-editor/esm/vs/basic-languages/ini/ini.contribution';
import 'monaco-editor/esm/vs/basic-languages/dockerfile/dockerfile.contribution';
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution';
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution';
import 'monaco-editor/esm/vs/basic-languages/shell/shell.contribution';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import { loader } from '@monaco-editor/react';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new jsonWorker();
    return new editorWorker();
  },
};

monaco.editor.defineTheme('acs-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b7a90', fontStyle: 'italic' },
    { token: 'string', foreground: '8be9fd' },
    { token: 'number', foreground: 'f5c76a' },
    { token: 'keyword', foreground: 'ff79c6' },
  ],
  colors: {
    'editor.background': '#0b0f1a',
    'editor.lineHighlightBackground': '#141b2d',
    'editorLineNumber.foreground': '#3b4a66',
    'editorIndentGuide.background1': '#1d2740',
    'editor.selectionBackground': '#1f3b5c',
  },
});

monaco.editor.defineTheme('acs-light', {
  base: 'vs',
  inherit: true,
  rules: [{ token: 'comment', foreground: '6b7280', fontStyle: 'italic' }],
  colors: { 'editor.background': '#ffffff', 'editorLineNumber.foreground': '#9aa5b5' },
});

loader.config({ monaco });

/** Which Monaco language matches a studio format. */
export const monacoLanguage = (format: string): string => {
  switch (format) {
    case 'json':
    case 'json5':
    case 'jsonc':
      return 'json';
    case 'yaml':
      return 'yaml';
    case 'xml':
      return 'xml';
    case 'ini':
    case 'env':
    case 'properties':
    case 'toml':
      return 'ini';
    case 'markdown':
      return 'markdown';
    case 'dockerfile':
      return 'dockerfile';
    case 'github-actions':
    case 'gitlab-ci':
    case 'k8s':
    case 'compose':
      return 'yaml';
    case 'sql':
      return 'sql';
    default:
      return 'plaintext';
  }
};
