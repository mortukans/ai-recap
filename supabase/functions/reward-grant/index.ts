// POST /reward-grant — grant ONE bonus recap credit after a rewarded-ad view.
// Requires a valid session (verify_jwt on): the credit is attributed to the calling account via RLS.
// Returns { credits } (new balance) or { credits: -1, capped: true } when the daily grant cap is hit.
//
// HARDENING TODO (before public launch): AdMob Server-Side Verification (SSV) should call this with a
// signed reward token we verify here, instead of trusting a client that says "I watched an ad". Until
// then, grant_bonus_credit caps grants per day and the AI functions' fair-use ceiling bounds cost.
import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return new Response('Unauthorized', { status: 401 });

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });

  // grant_bonus_credit uses auth.uid() from the JWT; it caps grants per day and returns the new balance.
  const { data, error } = await supabase.rpc('grant_bonus_credit', { max_per_day: 50 });
  if (error) return new Response(error.message, { status: 500 });

  const credits = data as number;
  return Response.json({ credits, capped: credits < 0 });
});
