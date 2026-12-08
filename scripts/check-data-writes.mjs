#!/usr/bin/env node
// Fails when a <button> whose onClick runs a mutation (`.mutate(` / `.mutateAsync(`) has neither `data-writes` nor
// `type="submit"` (PR #51 follow-up): OfflineWriteLock only disables those, so the button would stay pressable offline.
// The onClick is checked inline and, when it names a handler (`onClick={save}` / `onClick={() => save(x)}`), through
// that handler's body in the same file (one level). Run from the repo root (part of `pnpm lint`).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'apps', 'web', 'src');
const MUTATES = /\.mutate(?:Async)?\(/;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Text from `start` (an opening bracket) to its matching close, skipping strings roughly. */
function balanced(text, start) {
  const open = text[start];
  const close = { '{': '}', '(': ')', '<': '>' }[open];
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** The opening tag `<button …>` starting at `start` (JSX attribute values may contain `>` inside braces). */
function openingTag(text, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (depth === 0 && (c === '"' || c === "'")) quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** Body of a handler declared in the file: `const name = (...) => {…}` / `function name(...) {…}`. */
function handlerBody(text, name) {
  const decl = new RegExp(`(?:const|let|function)\\s+${name}\\b`).exec(text);
  if (!decl) return '';
  const brace = text.indexOf('{', decl.index + decl[0].length);
  const arrowExpr = text.slice(decl.index, decl.index + 400);
  // `const x = useCallback(() => m.mutate(), [])` or an expression-bodied arrow: take the statement.
  if (brace < 0) return arrowExpr;
  return text.slice(decl.index, brace) + balanced(text, brace);
}

const problems = [];
for (const file of walk(SRC)) {
  const text = fs.readFileSync(file, 'utf8');
  for (const m of text.matchAll(/<button\b/g)) {
    const tag = openingTag(text, m.index);
    const at = tag.indexOf('onClick={');
    if (at < 0) continue;
    if (/\bdata-writes\b/.test(tag) || /type=["']submit["']/.test(tag)) continue;
    const handler = balanced(tag, at + 'onClick='.length);
    let writes = MUTATES.test(handler);
    if (!writes) {
      for (const call of handler.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*(?:\(|\})/g)) {
        if (MUTATES.test(handlerBody(text, call[1]))) {
          writes = true;
          break;
        }
      }
    }
    if (writes) {
      const line = text.slice(0, m.index).split('\n').length;
      problems.push(`${path.relative(ROOT, file).split(path.sep).join('/')}:${line}`);
    }
  }
}

if (problems.length > 0) {
  console.error(
    `Buttons that run a mutation need data-writes (or type="submit") so OfflineWriteLock disables them offline (${problems.length}):`,
  );
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('data-writes: every button that runs a mutation is marked');
