// Validate the translation JSON files against en.ts.
// Reports, per locale: coverage (% of en keys translated) and PLACEHOLDER mismatches
// (a translated string that drops/renames a {{var}} — the only thing that can misrender;
// missing keys are safe because i18next falls back to English).
// Usage: node apps/mobile/scripts/i18n-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const dir = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', 'src', 'i18n');

// Load en.ts object literal without a TS toolchain (it is pure data).
const enSrc = fs.readFileSync(path.join(dir, 'en.ts'), 'utf8');
const body = enSrc.slice(enSrc.indexOf('export const en =') + 'export const en ='.length, enSrc.indexOf('\nexport type'));
// eslint-disable-next-line no-eval
const en = eval('(' + body.trim().replace(/;?\s*$/, '') + ')');

const PH = /\{\{\s*([\w]+)[^}]*\}\}/g;
const placeholders = (s) => new Set(typeof s === 'string' ? [...s.matchAll(PH)].map((m) => m[1]) : []);
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

/** Flatten to dot-paths → string leaves. */
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

const enFlat = flatten(en);
const enKeys = Object.keys(enFlat);
// Group base keys (strip plural suffix) so a locale that uses different plural forms still counts as covered.
const enBases = new Set(enKeys.map((k) => k.replace(PLURAL_SUFFIX, '')));
// A reference placeholder set per base (from en's _other/_one/first form).
const enRefByBase = {};
for (const k of enKeys) {
  const base = k.replace(PLURAL_SUFFIX, '');
  if (!(base in enRefByBase) || k.endsWith('_other')) enRefByBase[base] = placeholders(enFlat[k]);
}

const localesDir = path.join(dir, 'locales');
const files = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json')).sort();

let totalPhErrors = 0;
const rows = [];
for (const f of files) {
  const code = f.replace('.json', '');
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(localesDir, f), 'utf8'));
  } catch (e) {
    rows.push(`${code.padEnd(9)}  INVALID JSON: ${e.message}`);
    totalPhErrors++;
    continue;
  }
  const flat = flatten(data);
  const coveredBases = new Set(Object.keys(flat).map((k) => k.replace(PLURAL_SUFFIX, '')));
  const covered = [...enBases].filter((b) => coveredBases.has(b)).length;
  const pct = Math.round((covered / enBases.size) * 100);

  const phErrs = [];
  for (const [k, v] of Object.entries(flat)) {
    const base = k.replace(PLURAL_SUFFIX, '');
    const ref = enRefByBase[base];
    if (!ref) continue; // extra key not in en — harmless
    const got = placeholders(v);
    for (const p of ref) if (!got.has(p)) phErrs.push(`${k}: missing {{${p}}}`);
  }
  totalPhErrors += phErrs.length;
  rows.push(`${code.padEnd(9)}  ${String(pct).padStart(3)}%  (${covered}/${enBases.size})${phErrs.length ? `  ⚠ ${phErrs.length} placeholder issue(s)` : ''}`);
  for (const e of phErrs.slice(0, 8)) rows.push(`             - ${e}`);
}

console.log(`en base keys: ${enBases.size}\n`);
console.log(rows.join('\n'));
console.log(`\nPlaceholder issues total: ${totalPhErrors}`);
process.exit(totalPhErrors > 0 ? 1 : 0);
