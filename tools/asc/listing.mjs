#!/usr/bin/env node
/**
 * Push docs/store-listing/<locale>.json to App Store Connect for an editable version.
 *   node tools/asc/listing.mjs 1.5.3 [locale ...]
 * name/subtitle → appInfoLocalizations (editable appInfo); description/keywords/promo/whatsNew → appStoreVersionLocalizations.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { asc, APP_ID } from './client.mjs';

const [ver, ...only] = process.argv.slice(2);
const dir = new URL('../../docs/store-listing/', import.meta.url);
const locales = (only.length ? only : readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)));

const v = (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=${ver}&limit=1`)).data[0];
if (!v) throw new Error(`no version ${ver}`);
const infos = (await asc('GET', `/apps/${APP_ID}/appInfos`)).data;
const info = infos.find(i => (i.attributes.appStoreState ?? i.attributes.state) !== 'READY_FOR_SALE') ?? infos[0];
const infoLocs = (await asc('GET', `/appInfos/${info.id}/appInfoLocalizations?limit=200`)).data;
const verLocs = (await asc('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations?limit=200`)).data;

for (const loc of locales) {
  const d = JSON.parse(readFileSync(new URL(`${loc}.json`, dir), 'utf8'));
  try {
    const ia = { name: d.name, subtitle: d.subtitle, privacyPolicyUrl: 'https://mortukans.github.io/ai-recap/privacy.html' };
    const il = infoLocs.find(x => x.attributes.locale === loc);
    if (il) await asc('PATCH', `/appInfoLocalizations/${il.id}`, { data: { type: 'appInfoLocalizations', id: il.id, attributes: { name: d.name, subtitle: d.subtitle } } });
    else await asc('POST', '/appInfoLocalizations', { data: { type: 'appInfoLocalizations', attributes: { locale: loc, ...ia }, relationships: { appInfo: { data: { type: 'appInfos', id: info.id } } } } });
    const va = { description: d.description, keywords: d.keywords, promotionalText: d.promotionalText, whatsNew: d.whatsNew,
      supportUrl: 'https://mortukans.github.io/ai-recap/', marketingUrl: 'https://mortukans.github.io/ai-recap/' };
    const vl = (await asc('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations?limit=200`)).data.find(x => x.attributes.locale === loc);
    if (vl) await asc('PATCH', `/appStoreVersionLocalizations/${vl.id}`, { data: { type: 'appStoreVersionLocalizations', id: vl.id, attributes: { description: va.description, keywords: va.keywords, promotionalText: va.promotionalText, whatsNew: va.whatsNew } } });
    else await asc('POST', '/appStoreVersionLocalizations', { data: { type: 'appStoreVersionLocalizations', attributes: { locale: loc, ...va }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: v.id } } } } });
    console.log('ok  ', loc, '|', d.name, '|', d.subtitle);
  } catch (e) { console.log('FAIL', loc, String(e.message ?? e).slice(0, 300)); }
}
