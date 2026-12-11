import { asc, APP_ID } from './client.mjs';
const ver = async (s) => (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=${s}&limit=1`)).data[0];
const v15 = await ver('1.5.0'), v14 = await ver('1.4.0');
const old = await asc('GET', `/appStoreVersions/${v14.id}/appStoreReviewDetail`).catch(() => null);
const cur = await asc('GET', `/appStoreVersions/${v15.id}/appStoreReviewDetail`).catch(() => null);
const a = old?.data?.attributes ?? {};
console.log('old notes:', (a.notes ?? '').slice(0, 600));
const extra = '\n\n1.5.0: Calendar access is WRITE-ONLY (iOS 17+) and is requested only when the user chooses to add dates to the iPhone calendar. The app never reads the calendar.';
const notes = ((a.notes ?? '') + ((a.notes ?? '').includes('WRITE-ONLY') ? '' : extra)).slice(0, 4000);
const attrs = { contactFirstName: a.contactFirstName, contactLastName: a.contactLastName, contactPhone: a.contactPhone, contactEmail: a.contactEmail, demoAccountRequired: a.demoAccountRequired ?? false, notes };
if (cur?.data) {
  await asc('PATCH', `/appStoreReviewDetails/${cur.data.id}`, { data: { type: 'appStoreReviewDetails', id: cur.data.id, attributes: attrs } });
  console.log('updated review detail');
} else {
  await asc('POST', '/appStoreReviewDetails', { data: { type: 'appStoreReviewDetails', attributes: attrs, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: v15.id } } } } });
  console.log('created review detail');
}
