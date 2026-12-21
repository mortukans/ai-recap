import { readFileSync } from 'node:fs';
import { asc, APP_ID } from './client.mjs';
const [ver] = process.argv.slice(2);
const d = JSON.parse(readFileSync(new URL('../../docs/store-listing/en-US.json', import.meta.url), 'utf8'));
const v = (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=${ver}&limit=1`)).data[0];
const l = (await asc('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations`)).data.find(x => x.attributes.locale === 'en-US');
await asc('PATCH', `/appStoreVersionLocalizations/${l.id}`, { data: { type: 'appStoreVersionLocalizations', id: l.id, attributes: { promotionalText: d.promotionalText } } });
console.log('promo set on', ver);
