// Replace the build of a version that is already in review: cancel the submission, attach the new
// (VALID) build, submit again.  node swap-build.mjs 1.5.0 92
import { asc, APP_ID } from './client.mjs';
const [ver, buildNo] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const v = (await asc('GET', `/apps/${APP_ID}/appStoreVersions?filter[versionString]=${ver}&limit=1`)).data[0];
// 1. wait until the new build is processed
let build;
for (let i = 0; i < 60; i++) {
  build = (await asc('GET', `/builds?filter[app]=${APP_ID}&filter[version]=${buildNo}&limit=1`)).data[0];
  if (build?.attributes.processingState === 'VALID') break;
  console.log('build', buildNo, build?.attributes.processingState ?? 'not yet visible'); await sleep(60_000);
}
if (build?.attributes.processingState !== 'VALID') throw new Error('build not VALID');
// 2. cancel the open submission
const subs = await asc('GET', `/reviewSubmissions?filter[app]=${APP_ID}&filter[state]=WAITING_FOR_REVIEW,IN_REVIEW,READY_FOR_REVIEW&limit=5`);
for (const s of subs.data) {
  await asc('PATCH', `/reviewSubmissions/${s.id}`, { data: { type: 'reviewSubmissions', id: s.id, attributes: { canceled: true } } });
  console.log('cancel requested', s.id, s.attributes.state);
}
for (let i = 0; i < 30; i++) {
  const st = (await asc('GET', `/appStoreVersions/${v.id}`)).data.attributes.appVersionState;
  console.log('version state', st);
  if (['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED'].includes(st)) break;
  await sleep(20_000);
}
// 3. attach + resubmit
await asc('PATCH', `/appStoreVersions/${v.id}/relationships/build`, { data: { type: 'builds', id: build.id } });
console.log('attached build', buildNo);
const sub = await asc('POST', '/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } } });
await asc('POST', '/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: sub.data.id } }, appStoreVersion: { data: { type: 'appStoreVersions', id: v.id } } } } });
const done = await asc('PATCH', `/reviewSubmissions/${sub.data.id}`, { data: { type: 'reviewSubmissions', id: sub.data.id, attributes: { submitted: true } } });
console.log('resubmitted:', done.data.attributes.state);
