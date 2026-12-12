// POST /reward-grant — after a rewarded ad, claim ONE verified reward for the calling account.
// The reward itself is written by `admob-ssv` once Google's signed callback is verified (AdMob SSV);
// this function only claims it (claim_ad_reward: one bonus credit, daily cap). The callback usually
// lands within a few seconds of the ad closing, so we wait up to ~12 s for it.
// Returns { credits } (new balance), { credits: -1, capped: true } at the daily cap, or
// { credits: -2, pending: true } when no verified reward arrived.
import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return new Response('Unauthorized', { status: 401 });

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await supabase.rpc('claim_ad_reward');
    if (error) return new Response(error.message, { status: 500 });
    const credits = data as number;
    if (credits !== -2) return Response.json({ credits, capped: credits === -1 });
    await new Promise((r) => setTimeout(r, 1000));
  }
  return Response.json({ credits: -2, pending: true });
});
