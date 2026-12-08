#!/usr/bin/env node
// Fails when a literal `t('key')` in apps/web/src has no entry in locales/en/common.json and no inline default
// (#55): i18next would render the raw key to the user. A call with a default (`t('k', 'Text')` or
// `t('k', { defaultValue })`) shows its English default, so it is reported only with --strict. Dynamic keys (template
// literals, variables) are not checked. A plural key `x` passes when `x_one` / `x_other` exist.
// Run from the repo root (part of `pnpm lint`).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'apps', 'web', 'src');
const LOCALE = path.join(SRC, 'locales', 'en', 'common.json');

const keys = new Set();
(function flatten(obj, prefix) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key);
    else keys.add(key);
  }
})(JSON.parse(fs.readFileSync(LOCALE, 'utf8')), '');

function has(key) {
  return keys.has(key) || keys.has(`${key}_one`) || keys.has(`${key}_other`);
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

// `t('a.b'`, `t("a.b"`, `i18n.t('a.b'` and `i18nKey="a.b"`; a key is dotted words only.
const CALL = /(?<![\w$])(?:i18n\.)?t\(\s*(['"])([A-Za-z][\w-]*(?:\.[\w-]+)+)\1/g;
const TRANS = /i18nKey=(['"])([A-Za-z][\w-]*(?:\.[\w-]+)+)\1/g;

const STRICT = process.argv.includes('--strict');
// What follows the key: a string default or an options object with defaultValue.
const DEFAULT_AFTER = /^\s*,\s*(?:['"`]|\{[^}]*defaultValue)/;

const missing = [];
for (const file of walk(SRC)) {
  const text = fs.readFileSync(file, 'utf8');
  for (const re of [CALL, TRANS]) {
    for (const m of text.matchAll(re)) {
      if (has(m[2])) continue;
      if (
        !STRICT &&
        re === CALL &&
        DEFAULT_AFTER.test(text.slice(m.index + m[0].length, m.index + m[0].length + 400))
      ) {
        continue;
      }
      const line = text.slice(0, m.index).split('\n').length;
      missing.push(`${path.relative(ROOT, file).split(path.sep).join('/')}:${line}  ${m[2]}`);
    }
  }
}

if (missing.length > 0) {
  console.error(`i18n keys missing from apps/web/src/locales/en/common.json (${missing.length}):`);
  for (const m of missing) console.error(`  ${m}`);
  process.exit(1);
}
console.log(`i18n keys: every literal t('…') key exists in en/common.json`);
