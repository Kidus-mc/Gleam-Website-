// Runs every 5 minutes: checks that the website, Wix (bookings and listings) and Supabase (logins)
// answer. If any of them doesn't, the owner gets an email right away (at most one per problem every
// 10 minutes while it lasts). Errors on customers' requests are emailed as they happen (lib/ops.mjs);
// this catches outages even when nobody is using the site.
import { queryItems, SUPABASE_URL, SUPABASE_KEY } from '../lib/wix.mjs';
import { alertOwner } from '../lib/ops.mjs';

const SITE = process.env.URL || 'https://allgleam.netlify.app';
const within = (ms, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer in ' + ms / 1000 + 's')), ms))]);

async function check(name, fn) {
  const t = Date.now();
  try { await within(10_000, fn()); return { name, ok: true, ms: Date.now() - t }; }
  catch (e) { return { name, ok: false, ms: Date.now() - t, why: String(e && (e.code || e.message) || e).slice(0, 200) }; }
}

export async function runChecks() {
  return Promise.all([
    check('Website', async () => { const r = await fetch(SITE + '/', { redirect: 'manual' }); if (r.status >= 400) throw new Error('home page answered ' + r.status); }),
    check('Wix (bookings & listings)', () => queryItems('Detailers', { paging: { limit: 1 } })),
    check('Supabase (logins)', async () => { const r = await fetch(SUPABASE_URL + '/auth/v1/health', { headers: { apikey: SUPABASE_KEY } }); if (!r.ok) throw new Error('answered ' + r.status); }),
  ]);
}

export default async (req, ctx) => {
  const results = await runChecks();
  const bad = results.filter(r => !r.ok);
  for (const r of bad) {
    await alertOwner(null, 'watchdog ' + r.name, 'DOWN: ' + r.name + ' is not answering',
      ['The 5-minute check just failed: ' + r.why + '.', 'Customers will likely see errors until it recovers.',
        r.name.startsWith('Wix') ? 'Check status.wix.com, and that WIX_CLIENT_SECRET is still set in Netlify.' :
        r.name.startsWith('Supabase') ? 'Check status.supabase.com and the Supabase project (it may be paused).' :
        'Check app.netlify.com → allgleam → Deploys (a failed deploy?) and netlifystatus.com.']);
  }
  console.log('[watchdog]', results.map(r => r.name + ': ' + (r.ok ? 'ok ' + r.ms + 'ms' : 'FAIL ' + r.why)).join(' | '));
  return new Response(JSON.stringify(results), { headers: { 'Content-Type': 'application/json' } });
};

export const config = { schedule: '*/5 * * * *' };
