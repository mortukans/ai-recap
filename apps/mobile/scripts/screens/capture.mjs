// Automated screenshots of the real app UI, rendered by the Expo web build (no Mac / simulator).
//
//   1. node apps/mobile/scripts/screens/serve-web.mjs        (screenshot-mode web build on :8095)
//   2. node apps/mobile/scripts/screens/capture.mjs [outDir] [filter]
//
// Drives your installed Google Chrome (playwright-core, channel 'chrome' — no browser download) at
// iPhone 16 Pro size (402×874 pt @3x → 1206×2622 px). Chrome's safe-area emulation gives the app real
// iPhone insets, and an iOS status bar + home indicator are drawn into them. Every shot gets a fresh
// browser context → a fresh in-memory database seeded with the same fictional demo data
// (src/dev/demoSeed.web.ts), and starts on Home and taps through like a user. Failures are logged and
// skipped. `filter` (optional) only runs shots whose name contains it, e.g. "settings".
//
// Not capturable on web (take on a device if needed): iOS alerts/action sheets, share sheet, Lock Screen
// Live Activity / Dynamic Island, Apple Watch, Apple Calendar editor, the App Store rating prompt.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.SCREENS_BASE_URL ?? 'http://localhost:8095';
const OUT = path.resolve(process.argv[2] ?? path.join(here, 'out'));
const FILTER = process.argv[3] ?? '';
const W = 402;
const H = 874;
const INSETS = { top: 62, bottom: 34 };

const PLANS = {
  free: { unlimitedActive: false, byokLifetime: false },
  unlimited: { unlimitedActive: true, byokLifetime: false },
  byok: { unlimitedActive: false, byokLifetime: true },
};

const HOME_ROW = 'Produkta komandas Q4 ceļveža pārskats';

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────
async function settle(page, ms = 1600) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(ms);
}
/**
 * The match a finger would hit. Screens under the current one stay mounted and count as "visible"
 * (e.g. Home rows behind the Contexts tab), so prefer the match that is topmost at its own centre;
 * fall back to the first visible one (e.g. off-screen, Playwright scrolls it into view).
 */
async function topmostText(page, text, exact) {
  const all = page.getByText(text, { exact });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const n = await all.count();
    let firstVisible = null;
    for (let i = n - 1; i >= 0; i--) {
      const el = all.nth(i);
      if (!(await el.isVisible().catch(() => false))) continue;
      firstVisible = el;
      const onTop = await el
        .evaluate((node) => {
          const r = node.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && (hit === node || node.contains(hit) || hit.contains(node));
        })
        .catch(() => false);
      if (onTop) return el;
    }
    if (firstVisible) return firstVisible;
    await page.waitForTimeout(300);
  }
  throw new Error(`no visible "${text}"`);
}
async function tapText(page, text, { exact = true, settleMs } = {}) {
  await (await topmostText(page, text, exact)).click();
  await settle(page, settleMs);
}
async function tapLabel(page, label, { role, settleMs } = {}) {
  const loc = role ? page.getByRole(role, { name: label, exact: true }).first() : page.getByLabel(label, { exact: true }).first();
  await loc.waitFor({ state: 'visible', timeout: 15_000 });
  await loc.click();
  await settle(page, settleMs);
}
async function scrollBy(page, dy, x = W / 2, y = H / 2) {
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, dy);
  await settle(page, 1000);
}
async function type(page, placeholder, text) {
  const loc = page.getByPlaceholder(placeholder).first();
  await loc.waitFor({ state: 'visible', timeout: 15_000 });
  await loc.click();
  await loc.fill(text);
  await settle(page, 1400);
}
async function openTab(page, label) {
  await tapLabel(page, label, { role: 'tab' });
}
async function openRecap(page, title = HOME_ROW) {
  await tapText(page, title);
  await page.getByText('Kopsavilkums', { exact: true }).first().waitFor({ timeout: 15_000 });
  await settle(page, 2000);
}

/** iOS status bar (9:41, Dynamic Island, signal / Wi-Fi / battery) + home indicator, in the safe areas. */
async function drawDeviceChrome(page, dark) {
  await page.evaluate(
    ({ dark, top, bottom }) => {
      document.getElementById('__shot_chrome')?.remove();
      // Browser focus rings and text carets have no iOS equivalent.
      if (!document.getElementById('__shot_css')) {
        const css = document.createElement('style');
        css.id = '__shot_css';
        css.textContent = '*:focus,*:focus-visible{outline:none!important;box-shadow:none}input,textarea{caret-color:transparent}';
        document.head.appendChild(css);
      }
      const fg = dark ? '#FFFFFF' : '#000000';
      const root = document.createElement('div');
      root.id = '__shot_chrome';
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
      root.innerHTML = `
        <div style="position:absolute;top:0;left:0;right:0;height:${top}px;display:flex;align-items:center;justify-content:space-between;padding:0 34px 0 50px;box-sizing:border-box;font:600 17px -apple-system,'SF Pro Text','Hanken Grotesk',system-ui,sans-serif;color:${fg};letter-spacing:-0.2px">
          <span style="padding-top:4px">9:41</span>
          <span style="display:flex;gap:6px;align-items:center;padding-top:4px">
            <svg width="19" height="12" viewBox="0 0 19 12"><g fill="${fg}"><rect x="0" y="8" width="3.2" height="4" rx="1"/><rect x="5" y="5.5" width="3.2" height="6.5" rx="1"/><rect x="10" y="3" width="3.2" height="9" rx="1"/><rect x="15" y="0" width="3.2" height="12" rx="1"/></g></svg>
            <svg width="17" height="12" viewBox="0 0 17 12"><path fill="${fg}" d="M8.5 2.6c2.3 0 4.4.9 6 2.4l1.2-1.2C13.8 1.9 11.3.9 8.5.9S3.2 1.9 1.3 3.8L2.5 5c1.6-1.5 3.7-2.4 6-2.4Zm0 3.4c1.4 0 2.6.5 3.6 1.4l1.2-1.2C12 4.9 10.3 4.3 8.5 4.3s-3.5.6-4.8 1.9l1.2 1.2c1-.9 2.2-1.4 3.6-1.4Zm0 3.3c.5 0 1 .2 1.3.5L8.5 11.1 7.2 9.8c.3-.3.8-.5 1.3-.5Z"/></svg>
            <svg width="27" height="13" viewBox="0 0 27 13"><rect x="0.5" y="0.5" width="23" height="12" rx="3.8" fill="none" stroke="${fg}" stroke-opacity="0.4"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="${fg}"/><path d="M25 4.5v4c.8-.3 1.3-1.1 1.3-2s-.5-1.7-1.3-2Z" fill="${fg}" fill-opacity="0.45"/></svg>
          </span>
        </div>
        <div style="position:absolute;top:11px;left:50%;transform:translateX(-50%);width:125px;height:37px;border-radius:19px;background:#000"></div>
        <div style="position:absolute;bottom:${Math.round(bottom / 2 - 3)}px;left:50%;transform:translateX(-50%);width:139px;height:5px;border-radius:3px;background:${fg};opacity:${dark ? 0.85 : 0.9}"></div>`;
      document.body.appendChild(root);
    },
    { dark, top: INSETS.top, bottom: INSETS.bottom },
  );
}

// ── shots ─────────────────────────────────────────────────────────────────────────────────────────
// Each: name (file), opts (dark / plan / onboarded / empty), go(page) = taps from Home to the state.
const recap = (extra) => async (p) => {
  await openRecap(p);
  if (extra) await extra(p);
};
const SHOTS = [
  { name: '01-onboarding-top', opts: { onboarded: false }, go: async (p) => { await p.getByText('Skatīt plānus').first().waitFor(); } },
  { name: '02-onboarding-bottom', opts: { onboarded: false }, go: async (p) => { await p.getByText('Skatīt plānus').first().waitFor(); await scrollBy(p, 900); } },
  { name: '03-onboarding-dark', opts: { onboarded: false, dark: true }, go: async (p) => { await p.getByText('Skatīt plānus').first().waitFor(); } },
  { name: '04-home-empty', opts: { empty: true }, go: async () => {} },
  { name: '05-home', go: async () => {} },
  { name: '06-home-dark', opts: { dark: true }, go: async () => {} },
  { name: '07-home-scrolled', go: async (p) => scrollBy(p, 420) },
  { name: '11-home-search', go: async (p) => type(p, 'Meklēt ierakstos, transkriptos un kopsavilkumos', 'PIM') },
  { name: '16-recording', go: async (p) => { await tapLabel(p, 'Sākt ierakstu', { settleMs: 3500 }); } },
  { name: '17-recording-dark', opts: { dark: true }, go: async (p) => { await tapLabel(p, 'Sākt ierakstu', { settleMs: 3500 }); } },
  { name: '18-recording-paused', go: async (p) => { await tapLabel(p, 'Sākt ierakstu', { settleMs: 2500 }); await tapText(p, 'Pauzēt'); } },
  { name: '21-recording-context-picker', go: async (p) => { await tapLabel(p, 'Sākt ierakstu', { settleMs: 2500 }); await tapText(p, 'Darba sanāksme'); } },
  { name: '26-recap-top', go: recap() },
  { name: '27-recap-tasks', go: recap((p) => scrollBy(p, 560)) },
  { name: '28-recap-dates', go: recap((p) => scrollBy(p, 1400)) },
  { name: '29-recap-dark', opts: { dark: true }, go: recap() },
  { name: '29b-recap-dark-tasks', opts: { dark: true }, go: recap((p) => scrollBy(p, 560)) },
  { name: '30-recap-sales-call', go: async (p) => openRecap(p, 'Zvans ar SIA Ziemeļblāzma: piedāvājuma precizēšana') },
  { name: '38-recap-notes-sheet', go: recap((p) => tapText(p, 'Pārģenerēt ar piezīmēm')) },
  { name: '38b-notes-sheet-unlimited', opts: { plan: 'unlimited' }, go: recap((p) => tapText(p, 'Pārģenerēt ar piezīmēm')) },
  { name: '38c-notes-sheet-byok-no-key', opts: { plan: 'byok' }, go: recap((p) => tapText(p, 'Pārģenerēt ar piezīmēm')) },
  { name: '38d-notes-sheet-byok-key', opts: { plan: 'byok', byokKey: true }, go: recap((p) => tapText(p, 'Pārģenerēt ar piezīmēm')) },
  { name: '39a-recap-settings-free', go: recap(async (p) => { await tapLabel(p, 'Kopsavilkumu iestatījumi'); await scrollBy(p, 420, W / 2, 600); }) },
  { name: '39b-recap-settings-unlimited', opts: { plan: 'unlimited' }, go: recap(async (p) => { await tapLabel(p, 'Kopsavilkumu iestatījumi'); await scrollBy(p, 420, W / 2, 600); }) },
  { name: '39c-recap-settings-byok-key', opts: { plan: 'byok', byokKey: true }, go: recap(async (p) => { await tapLabel(p, 'Kopsavilkumu iestatījumi'); await scrollBy(p, 420, W / 2, 600); }) },
  { name: '38b-recap-context-picker', go: recap((p) => tapText(p, 'Produkta komanda')) },
  { name: '40-recap-versions-compare', go: recap(async (p) => { await scrollBy(p, 300); await tapText(p, 'Salīdzināt'); }) },
  { name: '41-recap-event-sheet', go: recap(async (p) => { await scrollBy(p, 1400); await tapText(p, 'Sanāksme ar Ziemeļblāzmu par jauno katalogu'); }) },
  { name: '45-transcript', go: recap((p) => tapLabel(p, 'Transkripts', { role: 'tab', settleMs: 2200 })) },
  { name: '47-transcript-search', go: recap(async (p) => { await tapLabel(p, 'Transkripts', { role: 'tab', settleMs: 2200 }); await type(p, 'Meklēt transkriptā', 'PIM'); }) },
  { name: '48-transcript-dark', opts: { dark: true }, go: recap((p) => tapLabel(p, 'Transkripts', { role: 'tab', settleMs: 2200 })) },
  { name: '50-speakers', go: recap(async (p) => { await tapLabel(p, 'Transkripts', { role: 'tab', settleMs: 2200 }); await tapText(p, 'Runātāji'); }) },
  { name: '52-chat', go: recap((p) => tapLabel(p, 'Jautāt AI', { role: 'tab', settleMs: 2200 })) },
  { name: '53-calendar-empty', opts: { empty: true }, go: (p) => openTab(p, 'Kalendārs') },
  { name: '54-calendar-month', go: (p) => openTab(p, 'Kalendārs') },
  { name: '55-calendar-month-dark', opts: { dark: true }, go: (p) => openTab(p, 'Kalendārs') },
  { name: '57-calendar-list', go: async (p) => { await openTab(p, 'Kalendārs'); await tapLabel(p, 'Saraksts', { role: 'tab' }); } },
  { name: '57b-calendar-list-dark', opts: { dark: true }, go: async (p) => { await openTab(p, 'Kalendārs'); await tapLabel(p, 'Saraksts', { role: 'tab' }); } },
  { name: '58-calendar-list-deadlines', go: async (p) => { await openTab(p, 'Kalendārs'); await tapLabel(p, 'Saraksts', { role: 'tab' }); await tapText(p, 'Termiņi', { exact: false }); } },
  { name: '59-calendar-event-sheet', go: async (p) => { await openTab(p, 'Kalendārs'); await tapLabel(p, 'Saraksts', { role: 'tab' }); await tapText(p, 'Sanāksme ar Ziemeļblāzmu par jauno katalogu'); } },
  { name: '61-contexts', go: (p) => openTab(p, 'Konteksti') },
  { name: '62-contexts-dark', opts: { dark: true }, go: (p) => openTab(p, 'Konteksti') },
  { name: '63-context-new', go: async (p) => { await openTab(p, 'Konteksti'); await tapLabel(p, 'Jauns konteksts'); } },
  { name: '64-context-custom', go: async (p) => { await openTab(p, 'Konteksti'); await tapText(p, 'Produkta komanda'); } },
  { name: '64b-context-custom-bottom', go: async (p) => { await openTab(p, 'Konteksti'); await tapText(p, 'Produkta komanda'); await scrollBy(p, 900); } },
  { name: '67-settings-free-top', go: (p) => openTab(p, 'Iestatījumi') },
  { name: '68-settings-free-bottom', go: async (p) => { await openTab(p, 'Iestatījumi'); await scrollBy(p, 2600); } },
  { name: '68b-settings-free-middle', go: async (p) => { await openTab(p, 'Iestatījumi'); await scrollBy(p, 700); } },
  { name: '69-settings-unlimited', opts: { plan: 'unlimited' }, go: (p) => openTab(p, 'Iestatījumi') },
  { name: '69b-settings-unlimited-bottom', opts: { plan: 'unlimited' }, go: async (p) => { await openTab(p, 'Iestatījumi'); await scrollBy(p, 2600); } },
  { name: '71-settings-byok-no-key', opts: { plan: 'byok' }, go: (p) => openTab(p, 'Iestatījumi') },
  { name: '72-settings-byok-key-top', opts: { plan: 'byok', byokKey: true }, go: (p) => openTab(p, 'Iestatījumi') },
  { name: '72b-settings-byok-key-bottom', opts: { plan: 'byok', byokKey: true }, go: async (p) => { await openTab(p, 'Iestatījumi'); await scrollBy(p, 2600); } },
  { name: '73-settings-feedback-sheet', go: async (p) => { await openTab(p, 'Iestatījumi'); await tapText(p, 'Ziņot par problēmu'); } },
  { name: '74-settings-language-picker', go: async (p) => { await openTab(p, 'Iestatījumi'); await tapText(p, 'Lietotnes valoda'); } },
  { name: '75-settings-dark', opts: { dark: true }, go: (p) => openTab(p, 'Iestatījumi') },
  { name: '78-paywall', go: async (p) => { await openTab(p, 'Iestatījumi'); await tapText(p, 'Free', { settleMs: 2000 }); } },
  { name: '79-paywall-dark', opts: { dark: true }, go: async (p) => { await openTab(p, 'Iestatījumi'); await tapText(p, 'Free', { settleMs: 2000 }); } },
  { name: '80-paywall-unlimited-active', opts: { plan: 'unlimited' }, go: async (p) => { await openTab(p, 'Iestatījumi'); await tapText(p, 'Unlimited', { settleMs: 2000 }); } },
];

// ── run ───────────────────────────────────────────────────────────────────────────────────────────
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
const results = [];
for (const shot of SHOTS.filter((s) => s.name.includes(FILTER))) {
  const o = { dark: false, plan: 'free', onboarded: true, empty: false, byokKey: false, ...(shot.opts ?? {}) };
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 3,
    locale: 'lv-LV',
    timezoneId: 'Europe/Riga',
    colorScheme: o.dark ? 'dark' : 'light',
  });
  await context.addInitScript(
    ({ plan, onboarded, empty, byokKey }) => {
      localStorage.setItem('airecap.entitlements', JSON.stringify(plan));
      localStorage.setItem('airecap.pref.liveTranscriptionMinutes', '0'); // no backend → no live passes
      localStorage.setItem('airecap.pref.defaultContextId', 'builtin:workMeeting'); // last-used context
      if (onboarded) localStorage.setItem('airecap.pref.onboarded', '1');
      if (empty) localStorage.setItem('airecap.demo.empty', '1');
      if (byokKey) localStorage.setItem('airecap.demo.byokKey', '1');
    },
    { plan: PLANS[o.plan], onboarded: o.onboarded, empty: o.empty, byokKey: o.byokKey },
  );
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: INSETS.top, topMax: INSETS.top, bottom: INSETS.bottom, bottomMax: INSETS.bottom, left: 0, leftMax: 0, right: 0, rightMax: 0 },
  });
  const file = path.join(OUT, `${shot.name}.png`);
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    if (o.onboarded && !o.empty) await page.getByText(HOME_ROW, { exact: true }).first().waitFor({ timeout: 30_000 });
    await settle(page, 2200);
    await shot.go(page);
    await settle(page, 600);
    await drawDeviceChrome(page, o.dark);
    await page.screenshot({ path: file });
    results.push(`ok    ${shot.name}`);
  } catch (e) {
    results.push(`FAIL  ${shot.name}: ${String(e.message ?? e).split('\n')[0]}`);
  } finally {
    await context.close();
  }
  console.log(results.at(-1));
}
await browser.close();
console.log(`\n${results.filter((r) => r.startsWith('ok')).length}/${results.length} shots → ${OUT}`);
