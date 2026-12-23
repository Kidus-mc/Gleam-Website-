// "Something broke" emails to Gleam's owner (ADMIN_EMAIL), sent the moment a server error happens.
// Each kind of problem is emailed at most once every 10 minutes per running server, and never more
// than 20 a day per server, so a bad outage can't flood the inbox or use up the Resend email quota.
import { sendEmail, adminEmail } from './notify.mjs';
import { PAUSED } from './paused.mjs';

const COOLDOWN_MS = 10 * 60_000;
const MAX_PER_DAY = 20;
const lastSent = new Map();       // problem key -> time last emailed
let day = '', sentToday = 0;

/** Emails the owner about a problem. Never throws, never slows the request down (uses ctx.waitUntil). */
export function alertOwner(ctx, key, subject, lines) {
  if (PAUSED) return Promise.resolve('skipped');
  try {
    const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
    if (today !== day) { day = today; sentToday = 0; }
    if (now - (lastSent.get(key) || 0) < COOLDOWN_MS || sentToday >= MAX_PER_DAY || !adminEmail()) return Promise.resolve('skipped');
    lastSent.set(key, now); sentToday++;
    if (lastSent.size > 500) lastSent.clear();
    const when = new Date(now).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' (Eastern)';
    const p = sendEmail(adminEmail(), '[Gleam alert] ' + subject, [subject, '', ...lines, '', 'When: ' + when,
      'More detail: Netlify → allgleam → Logs → Functions.', 'You get one email per problem every 10 minutes at most while it keeps happening.'])
      .catch(() => 'failed');
    if (ctx && typeof ctx.waitUntil === 'function') { ctx.waitUntil(p); return Promise.resolve('queued'); }
    return p;
  } catch { return Promise.resolve('failed'); }
}

// Plain-words explanations for the error codes the server uses.
export const WHY = {
  wix_error: 'Wix (where bookings and listings are stored) returned an error.',
  wix_busy: 'Wix is refusing requests because too many were sent in the last minute (quota), even after retrying.',
  wix_down: 'Wix could not be reached at all, even after retrying.',
  not_configured: 'The WIX_CLIENT_SECRET in Netlify is missing or Wix rejected it.',
  auth_down: 'Supabase (logins) could not be reached, so logged-in members are being turned away.',
  server_error: 'An unexpected bug in Gleam\'s server code.',
};
