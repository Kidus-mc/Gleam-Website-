// The sign-up and login pages report problems that happen in the visitor's browser (where the server
// never sees them), e.g. Supabase refusing sign-ups because its email limit is used up. Only a short,
// fixed list of problem names is accepted, and the owner is emailed about each at most every 10 minutes.
import { json } from '../lib/wix.mjs';
import { alertOwner } from '../lib/ops.mjs';

const WHERE = { signup: 'Sign-up', login: 'Log in', google: 'Continue with Google', reset: 'Password reset' };
const HINT = {
  tooMany: 'Supabase is refusing because of its rate limits. If this is sign-up or password reset, the usual cause is the email limit: Supabase\'s built-in email sender only allows a few emails an hour. Fix: Supabase → Authentication → Emails → SMTP Settings (custom SMTP), or turn off "Confirm email".',
  generic: 'Supabase returned an unexpected error. Check Supabase → Logs → Auth.',
  email: 'Supabase refused to send the confirmation email: its built-in email sender only delivers to members of your Supabase team, so real customers can\'t finish signing up with email. Fix: add custom SMTP (needs a domain), or turn off "Confirm email" in Supabase → Authentication → Providers → Email.',
  network: 'The visitor\'s browser could not reach Supabase at all.',
};
let hour = -1, sentThisHour = 0;

export default async (req, ctx) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const b = await req.json().catch(() => ({}));
  const where = String(b.where || ''), kind = String(b.kind || ''), code = String(b.code || '').replace(/[^\w.-]/g, '').slice(0, 40);
  const status = Number(b.status) || 0;
  if (!WHERE[where] || !HINT[kind]) return json(400, { error: 'bad_request' });
  const h = Math.floor(Date.now() / 3600_000);
  if (h !== hour) { hour = h; sentThisHour = 0; }
  if (sentThisHour < 6) {
    const r = await alertOwner(ctx, 'client ' + where + ' ' + kind, 'Problem: ' + WHERE[where] + ' is failing for visitors',
      [HINT[kind], 'What Supabase said: ' + (code || 'no code') + (status ? ' (HTTP ' + status + ')' : '') + '.', 'Reported by a visitor\'s browser, so the details can\'t be fully trusted.']);
    if (r === 'queued' || r === 'sent') sentThisHour++;
  }
  return json(200, { ok: true });
};

export const config = { path: '/api/report' };
