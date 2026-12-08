/**
 * Diffing, without a dependency.
 *
 * Line diff is an LCS over lines, capped so a 10 000-line file cannot pin a Worker CPU. `structuralDiff` compares two
 * parsed values key-by-key, which is what the JSON/YAML panes show.
 */

import { parseData, serializeData } from './formats-data';

export type DiffLine = { type: 'same' | 'add' | 'del'; left?: number; right?: number; text: string };

const MAX_LINES = 3000;

export function lineDiff(leftText: string, rightText: string): { lines: DiffLine[]; added: number; removed: number; truncated: boolean } {
  const left = String(leftText ?? '').split('\n');
  const right = String(rightText ?? '').split('\n');
  const truncated = left.length > MAX_LINES || right.length > MAX_LINES;
  const a = left.slice(0, MAX_LINES);
  const b = right.slice(0, MAX_LINES);

  // strip the common prefix and suffix first — most edits are small
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const table: number[][] = Array.from({ length: midA.length + 1 }, () => new Array(midB.length + 1).fill(0));
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  for (let index = 0; index < start; index++) lines.push({ type: 'same', left: index + 1, right: index + 1, text: a[index] });
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      lines.push({ type: 'same', left: start + i + 1, right: start + j + 1, text: midA[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ type: 'del', left: start + i + 1, text: midA[i] });
      removed++;
      i++;
    } else {
      lines.push({ type: 'add', right: start + j + 1, text: midB[j] });
      added++;
      j++;
    }
  }
  while (i < midA.length) {
    lines.push({ type: 'del', left: start + i + 1, text: midA[i++] });
    removed++;
  }
  while (j < midB.length) {
    lines.push({ type: 'add', right: start + j + 1, text: midB[j++] });
    added++;
  }
  for (let index = 0; index < a.length - endA; index++) {
    lines.push({ type: 'same', left: endA + index + 1, right: endB + index + 1, text: a[endA + index] });
  }

  return { lines, added, removed, truncated };
}

export type StructuralChange = { path: string; kind: 'added' | 'removed' | 'changed'; before?: unknown; after?: unknown };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function structuralDiff(before: unknown, after: unknown, path = ''): StructuralChange[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (isObject(before) && isObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    const out: StructuralChange[] = [];
    for (const key of keys) {
      const at = path ? `${path}.${key}` : key;
      if (!(key in before)) out.push({ path: at, kind: 'added', after: after[key] });
      else if (!(key in after)) out.push({ path: at, kind: 'removed', before: before[key] });
      else out.push(...structuralDiff(before[key], after[key], at));
    }
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const out: StructuralChange[] = [];
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index++) {
      const at = `${path}[${index}]`;
      if (index >= before.length) out.push({ path: at, kind: 'added', after: after[index] });
      else if (index >= after.length) out.push({ path: at, kind: 'removed', before: before[index] });
      else out.push(...structuralDiff(before[index], after[index], at));
    }
    return out;
  }
  return [{ path: path || '(root)', kind: 'changed', before, after }];
}

/** Pretty-print with 2-space indentation, or minify — the two formatting actions on the toolbar. */
export function formatText(format: string, text: string, mode: 'pretty' | 'minify'): { ok: boolean; text: string; error?: string } {
  const source = String(text ?? '');
  if (format === 'json' || format === 'jsonc' || format === 'json5' || format === 'yaml' || format === 'toml') {
    try {
      const parsed = parseData(format as never, source);
      if (!parsed.ok) return { ok: false, text: source, error: parsed.error };
      let out = serializeData(format as never, parsed.value);
      if (mode === 'minify') out = JSON.stringify(parsed.value);
      return { ok: true, text: out };
    } catch (error) {
      return { ok: false, text: source, error: (error as Error).message };
    }
  }
  if (format === 'xml' || format === 'csv' || format === 'ini' || format === 'env' || format === 'properties') {
    const trimmed = mode === 'minify'
      ? source.split('\n').map((line) => line.trim()).filter(Boolean).join(format === 'xml' ? '' : '\n')
      : source.split('\n').map((line) => line.replace(/\s+$/, '')).join('\n').trimEnd() + '\n';
    return { ok: true, text: trimmed };
  }
  // a generator's output: only trailing whitespace and tabs are normalised
  const normalised = source.split('\n').map((line) => line.replace(/\t/g, '  ').replace(/\s+$/, '')).join('\n');
  return { ok: true, text: normalised.trimEnd() + '\n' };
}
