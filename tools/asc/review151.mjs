import { asc, APP_ID } from './client.mjs';
const v = (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=1.5.1&limit=1`)).data[0];
const cur = await asc('GET', `/appStoreVersions/${v.id}/appStoreReviewDetail`);
const notes = cur.data.attributes.notes ?? '';
const add = '\n\n1.5.1: On the Free plan, after the 5 weekly recaps are used, the user may OPTIONALLY watch a rewarded ad (Google AdMob) for one more recap. Non-personalized ads only; the app does not request App Tracking Transparency and does not use the IDFA. Rewards are confirmed by AdMob server-side verification. Unlimited and own-key plans show no ads.';
if (!notes.includes('1.5.1:')) await asc('PATCH', `/appStoreReviewDetails/${cur.data.id}`, { data: { type: 'appStoreReviewDetails', id: cur.data.id, attributes: { notes: (notes + add).slice(0, 4000) } } });
console.log('review notes ok');
