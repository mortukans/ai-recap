// AI Recap weekly owner report — see core.mjs. Numbers come from public.weekly_stats().
import { runReport } from './core.mjs';
await runReport({
  name: 'AI Recap', appId: '6813450802', sku: 'EX1789728728652', tint: '#eef0f7',
  people: 'users', peopleCap: 'Users', countLabel: 'Recordings',
  activeKey: 'active_week', newKey: 'users_new', totalKey: 'users_total',
  footnote: 'Users = people who opened the app that day (from in-app analytics, Riga time). AI cost is the estimate logged per request.',
  sections: ({ row, p }) => {
    const e = p.events ?? {};
    const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
    return `<h3 style="margin:20px 0 6px">Usage</h3><table style="font-size:14px">
${row('Used on 2+ days', p.returning)}${row('App opens', e.app_open ?? 0)}${row('Recordings started', e.recording_started ?? 0)}
${row('Minutes recorded / transcribed', `${p.recording_minutes} / ${p.transcription_minutes}`)}
${row('Recaps made', `${e.recap_succeeded ?? 0} of ${e.recap_started ?? 0} started (${pct(e.recap_succeeded ?? 0, e.recap_started ?? 0)} success)`)}
${row('Transcripts failed', e.transcript_failed ?? 0)}${row('Onboarding completed', e.onboarding_complete ?? 0)}
${row('Hosted AI cost (estimate)', '$' + p.ai_cost_usd)}</table>
<h3 style="margin:20px 0 6px">Money</h3><table style="font-size:14px">
${row('Paywall views', e.paywall_viewed ?? 0)}${row('Purchases in app / cancelled', `${e.purchase_succeeded ?? 0} / ${e.purchase_cancelled ?? 0}`)}
${row('Unlimited subscribers now', p.unlimited_active)}${row('BYOK lifetime owners', p.byok_lifetime)}
${row('Rewarded ads watched', `${p.ad_rewards} (offered ${e.ad_offered ?? 0}, completed ${e.ad_completed ?? 0}, failed ${e.ad_failed ?? 0})`)}</table>
<h3 style="margin:20px 0 6px">Health</h3><table style="font-size:14px">
${row('Errors logged / crashes', `${p.errors} / ${p.crashes}`)}
${row('Most common errors', (p.top_errors ?? []).map((t) => `${t.name} (${t.n})`).join(', ') || '–')}${row('Bug reports & feature requests', p.feedback)}</table>`;
  },
});
