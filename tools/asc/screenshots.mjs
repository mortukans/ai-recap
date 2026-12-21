#!/usr/bin/env node
/**
 * Replace the iPhone 6.5" screenshots of an editable version, per locale, from design/store-screenshots/locales/<locale>/*.png
 *   node tools/asc/screenshots.mjs 1.5.3 [locale ...]
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { asc, APP_ID } from './client.mjs';

const TYPE = 'APP_IPHONE_65';
const [ver, ...only] = process.argv.slice(2);
const root = new URL('../../design/store-screenshots/locales/', import.meta.url);
const locales = only.length ? only : readdirSync(root);
const v = (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=${ver}&limit=1`)).data[0];
if (!v) throw new Error(`no version ${ver}`);
const locs = (await asc('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations?limit=200`)).data;

for (const loc of locales) {
  const l = locs.find(x => x.attributes.locale === loc);
  if (!l) { console.log('skip (no localization)', loc); continue; }
  const sets = (await asc('GET', `/appStoreVersionLocalizations/${l.id}/appScreenshotSets`)).data;
  let set = sets.find(s => s.attributes.screenshotDisplayType === TYPE);
  if (set) {
    for (const s of (await asc('GET', `/appScreenshotSets/${set.id}/appScreenshots?limit=50`)).data) await asc('DELETE', `/appScreenshots/${s.id}`);
  } else {
    set = (await asc('POST', '/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: TYPE },
      relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: l.id } } } } })).data;
  }
  const dir = new URL(`${loc}/`, root);
  const files = readdirSync(dir).filter(f => f.endsWith('.png')).sort();
  for (const f of files) {
    const buf = readFileSync(new URL(f, dir));
    const shot = (await asc('POST', '/appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: f, fileSize: buf.length },
      relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: set.id } } } } })).data;
    for (const op of shot.attributes.uploadOperations) {
      const headers = Object.fromEntries(op.requestHeaders.map(h => [h.name, h.value]));
      const r = await fetch(op.url, { method: op.method, headers, body: buf.subarray(op.offset, op.offset + op.length) });
      if (!r.ok) throw new Error(`upload ${f} part → ${r.status}`);
    }
    await asc('PATCH', `/appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id,
      attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(buf).digest('hex') } } });
  }
  console.log('ok', loc, files.length);
}
