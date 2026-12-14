// notify-feedback — emails the owner about each new "Ziņot par problēmu" / "Ieteikt funkciju" report.
// Called by the feedback_notify trigger (pg_net) right after a feedback row is inserted:
//   POST { id }   header x-notify-secret: <NOTIFY_SECRET>
// Sends through Resend.
import { createClient } from "jsr:@supabase/supabase-js@2";

const RESEND_KEY = Deno.env.get("RESEND_API_KEY")!;
const SECRET = Deno.env.get("NOTIFY_SECRET")!;
const TO = Deno.env.get("NOTIFY_EMAIL") ?? "mortukans@gmail.com";
const FROM = "AI Recap <onboarding@resend.dev>";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

Deno.serve(async (req) => {
  if (req.headers.get("x-notify-secret") !== SECRET) return new Response("forbidden", { status: 403 });
  const { id } = await req.json();
  const { data: f, error } = await admin.from("feedback").select("*").eq("id", id).single();
  if (error || !f) return new Response("not found", { status: 404 });

  const ticket = "AR-" + String(f.id).slice(0, 8).toUpperCase();
  let account = "deleted";
  if (f.user_id) {
    const { data: u } = await admin.auth.admin.getUserById(f.user_id);
    account = (u?.user?.is_anonymous ? "anonymous" : u?.user?.email) ?? f.user_id;
  }
  const kind = f.kind === "bug" ? "Bug report" : "Feature request";
  const rows: [string, unknown][] = [
    ["Ticket", ticket], ["Account", account], ["Plan", f.plan],
    ["Reply to", f.contact_email ? f.contact_email + " (gave contact email)" : "no contact email"],
    ["App version", [f.app_version, f.build_number && `(${f.build_number})`].filter(Boolean).join(" ")],
    ["Device", [f.device_model, f.platform && f.os_version ? `${f.platform} ${f.os_version}` : f.platform].filter(Boolean).join(" · ")],
    ["App language", f.app_language], ["Time", f.created_at],
  ];
  const html = `<h2 style="font-family:sans-serif">AI Recap · ${esc(kind)}</h2>
<p style="font-family:sans-serif;font-size:15px;white-space:pre-wrap">${esc(f.message)}</p>
<table style="font-family:sans-serif;font-size:13px">${rows.filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `<tr><td style="color:#666;padding-right:12px">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>`;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM, to: [TO], subject: `AI Recap ${kind} ${ticket}`, html,
      ...(f.contact_email ? { reply_to: f.contact_email } : {}),
    }),
  });
  return new Response(await r.text(), { status: r.ok ? 200 : 502 });
});
