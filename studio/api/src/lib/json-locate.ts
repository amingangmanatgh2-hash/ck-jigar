/**
 * Where exactly is the JSON broken?
 *
 * V8 answers with a snippet ("Unexpected token ',', ... is not valid JSON") and no offset, which is useless in an
 * editor. This scanner reads the document the way the grammar does and returns the first position that cannot be
 * valid, plus the line and column to jump to.
 */

export type JsonProblem = { message: string; offset: number; line: number; column: number };

const isSpace = (char: string): boolean => char === ' ' || char === '\t' || char === '\n' || char === '\r';
const isDigit = (char: string): boolean => char >= '0' && char <= '9';

export function locateJsonProblem(source: string): JsonProblem | null {
  const text = source;
  let index = 0;
  const toProblem = (message: string, at = index): JsonProblem => {
    const before = text.slice(0, at);
    const line = before.split('\n').length;
    const column = at - before.lastIndexOf('\n');
    return { message, offset: at, line, column };
  };

  const skipSpace = (): void => {
    while (index < text.length && isSpace(text[index])) index++;
  };

  const readString = (): string | null => {
    // index is on the opening quote
    const start = index;
    index++;
    while (index < text.length) {
      const char = text[index];
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '"') {
        index++;
        return text.slice(start, index);
      }
      if (char === '\n') return null;
      index++;
    }
    return null;
  };

  const readNumber = (): boolean => {
    const start = index;
    if (text[index] === '-') index++;
    while (index < text.length && isDigit(text[index])) index++;
    if (text[index] === '.') {
      index++;
      while (index < text.length && isDigit(text[index])) index++;
    }
    if (text[index] === 'e' || text[index] === 'E') {
      index++;
      if (text[index] === '+' || text[index] === '-') index++;
      while (index < text.length && isDigit(text[index])) index++;
    }
    return index > start;
  };

  type Frame = { kind: '{' | '['; expect: 'key' | 'value' | 'comma' };
  const stack: Frame[] = [];

  const readValue = (): JsonProblem | null => {
    skipSpace();
    if (index >= text.length) return toProblem('unexpected end of input — a value was expected');
    const char = text[index];
    if (char === '{' || char === '[') {
      // the main loop takes over from here; the frame decides whether a key or a value comes next
      stack.push({ kind: char, expect: char === '{' ? 'key' : 'value' });
      index++;
      return null;
    }
    if (char === '"') {
      const literal = readString();
      if (literal === null) return toProblem('unterminated string');
      return null;
    }
    if (char === '-' || isDigit(char)) {
      if (!readNumber()) return toProblem('a number is malformed');
      return null;
    }
    for (const literal of ['true', 'false', 'null']) {
      if (text.startsWith(literal, index)) {
        index += literal.length;
        return null;
      }
    }
    return toProblem(`"${char}" cannot start a value`);
  };

  const nextToken = (): JsonProblem | null => {
    while (index < text.length) {
      skipSpace();
      if (index >= text.length) break;
      const char = text[index];
      const frame = stack[stack.length - 1];

      if (!frame) {
        // top level: exactly one value, then only whitespace
        const depth = stack.length;
        const problem = readValue();
        if (problem) return problem;
        if (stack.length > depth) continue; // an object/array opened: its contents belong to the loop
        skipSpace();
        if (index < text.length) return toProblem(`"${text[index]}" appears after the top-level value`);
        return null;
      }

      if (char === '}' || char === ']') {
        const expected = frame.kind === '{' ? '}' : ']';
        if (char !== expected) return toProblem(`expected "${expected}" but found "${char}"`);
        if (frame.expect === 'key' && frame.kind === '{' && index > 0) {
          // {} is fine; {,} or {"a":1,} is not
          const before = text.slice(0, index).trimEnd();
          if (!before.endsWith('{')) {
            if (!before.endsWith('"') && frame.expect === 'key') {
              // fallthrough to the trailing-comma check below
            }
          }
        }
        // a trailing comma leaves us expecting a value/key
        if (frame.expect === 'comma') {
          // ok
        } else if (frame.expect === 'value') {
          const before = text.slice(0, index).trimEnd();
          if (!before.endsWith('[')) return toProblem(`"${char}" closes the container where a value was expected`);
        } else if (frame.expect === 'key') {
          const before = text.slice(0, index).trimEnd();
          if (!before.endsWith('{')) return toProblem(`"${char}" closes the object where a key was expected`);
        }
        stack.pop();
        index++;
        continue;
      }

      if (char === ',') {
        if (frame.expect !== 'comma') return toProblem(frame.kind === '{' ? 'a key and a value were expected before this comma' : 'a value was expected before this comma');
        frame.expect = frame.kind === '{' ? 'key' : 'value';
        index++;
        continue;
      }

      if (frame.kind === '{' && frame.expect === 'key') {
        if (char !== '"') return toProblem(`a double-quoted key was expected, found "${char}"`);
        const key = readString();
        if (key === null) return toProblem('unterminated key');
        skipSpace();
        if (text[index] !== ':') return toProblem('a colon was expected after the key');
        index++;
        frame.expect = 'value';
        continue;
      }

      if (frame.expect === 'value') {
        const problem = readValue();
        if (problem) return problem;
        frame.expect = 'comma';
        continue;
      }

      // frame.expect === 'comma'
      return toProblem(`"," or "${frame.kind === '{' ? '}' : ']'}" was expected, found "${char}"`);
    }

    if (stack.length) {
      const frame = stack[stack.length - 1];
      return toProblem(`unclosed "${frame.kind}" — ${frame.kind === '{' ? 'an object' : 'an array'} was never closed`, text.length);
    }
    if (!text.trim()) return toProblem('the document is empty', 0);
    return null;
  };

  return nextToken();
}
