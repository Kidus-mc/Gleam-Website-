// Runs every 5 minutes: checks that the website, Wix (bookings and listings) and Supabase (logins)
// answer. If any of them doesn't, the owner gets an email right away (at most one per problem every
// 10 minutes while it lasts). Errors on customers' requests are emailed as they happen (lib/ops.mjs);
// this catches outages even when nobody is using the site.
import { queryItems, SUPABASE_URL, SUPABASE_KEY } from '../lib/wix.mjs';
import { alertOwner } from '../lib/ops.mjs';
import { PAUSED } from '../lib/paused.mjs';

const SITE = process.env.URL || 'https://allgleam.netlify.app';
const within = (ms, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer in ' + ms / 1000 + 's')), ms))]);

// A single failed connection is normal on the internet (a blip), so one failure never sends an email:
// each check is tried up to 3 times over about 20 seconds, and only counts as down if all 3 fail.
const TRIES = 3, GAP_MS = 3_000, LIMIT_MS = 6_000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function check(name, fn) {
  const t = Date.now(), whys = [];
  for (let n = 1; n <= TRIES; n++) {
    try {
      await within(LIMIT_MS, fn());
      if (whys.length) console.log('[watchdog] ' + name + ' blip (recovered on try ' + n + '): ' + whys.join(' / '));
      return { name, ok: true, ms: Date.now() - t, tries: n };
    } catch (e) { whys.push(String(e && (e.code || e.message) || e).slice(0, 120)); }
    if (n < TRIES) await sleep(GAP_MS);
  }
  return { name, ok: false, ms: Date.now() - t, tries: TRIES, why: whys.join(' / ').slice(0, 300) };
}

export async function runChecks() {
  return Promise.all([
    check('Website', async () => { const r = await fetch(SITE + '/', { redirect: 'manual' }); if (r.status >= 400) throw new Error('home page answered ' + r.status); }),
    check('Wix (bookings & listings)', () => queryItems('Detailers', { paging: { limit: 1 } })),
    check('Supabase (logins)', async () => { const r = await fetch(SUPABASE_URL + '/auth/v1/health', { headers: { apikey: SUPABASE_KEY } }); if (!r.ok) throw new Error('answered ' + r.status); }),
  ]);
}

export default async (req, ctx) => {
  if (PAUSED) return new Response('paused');
  const results = await runChecks();
  const bad = results.filter(r => !r.ok);
  for (const r of bad) {
    await alertOwner(null, 'watchdog ' + r.name, 'DOWN: ' + r.name + ' is not answering',
      ['The 5-minute check failed ' + r.tries + ' times in a row over ' + Math.round(r.ms / 1000) + ' seconds: ' + r.why + '.', 'Customers will likely see errors until it recovers.',
        r.name.startsWith('Wix') ? 'Check status.wix.com, and that WIX_CLIENT_SECRET is still set in Netlify.' :
        r.name.startsWith('Supabase') ? 'Check status.supabase.com and the Supabase project (it may be paused).' :
        'Check app.netlify.com → allgleam → Deploys (a failed deploy?) and netlifystatus.com.']);
  }
  console.log('[watchdog]', results.map(r => r.name + ': ' + (r.ok ? 'ok ' + r.ms + 'ms' : 'FAIL ' + r.why)).join(' | '));
  return new Response(JSON.stringify(results), { headers: { 'Content-Type': 'application/json' } });
};

export const config = { schedule: '*/5 * * * *' };
