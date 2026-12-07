/**
 * Native/default variant: no demo recorder. The fake live recording for the automated screenshot web
 * build lives in demoRecorder.web.ts, which Metro bundles only for web — iOS/Android never contain it.
 */
export function createDemoRecorder(): unknown {
  return null;
}
