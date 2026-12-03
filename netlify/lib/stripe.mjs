// Stripe (card payments) for Gleam. Switches on by itself once its keys are added in
// Netlify → Site configuration → Environment variables; until then every payment feature is skipped
// and bookings work as before (the customer pays the detailer directly). Keys never go in the code.
//
//   STRIPE_SECRET_KEY        from dashboard.stripe.com → Developers → API keys (sk_test_… while testing)
//   STRIPE_PUBLISHABLE_KEY   same page (pk_test_…); public, sent to the booking page
//   STRIPE_WEBHOOK_SECRET          from Developers → Webhooks → the "Your account" endpoint (whsec_…)
//   STRIPE_CONNECT_WEBHOOK_SECRET  same page → the "Connected accounts" endpoint (whsec_…). Stripe signs
//                                  events about detailers' accounts (account.updated) with this one.
//   Both endpoints use the same address: https://allgleam.netlify.app/api/stripe-webhook
//
// How money moves: the customer's card is saved when they book. After the detailer marks the job done,
// one charge (price + tip) is made on Gleam's Stripe account and sent on to the detailer's own Stripe
// account, minus Gleam's fee (10% of the price, never of the tip). Stripe's card fees come out of
// Gleam's fee.

const fail = (status, code) => Object.assign(new Error(code), { status, code });
const env = k => (process.env[k] || '').trim();

export const FEE_RATE = 0.10;
export const SITE = 'https://allgleam.netlify.app';
export const stripeOn = () => !!env('STRIPE_SECRET_KEY');
export const publishableKey = () => env('STRIPE_PUBLISHABLE_KEY');
export const cents = dollars => Math.round(Number(dollars) * 100);

// Stripe wants form fields, with nested objects written as a[b][c]=v.
function form(obj, prefix, out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === 'object' ? form(x, key + '[' + i + ']', out) : out.append(key + '[' + i + ']', String(x)));
    else if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

/** Calls the Stripe API. Card problems come back as { error } instead of throwing. */
export async function stripe(path, params, { method = 'POST', idem } = {}) {
  const key = env('STRIPE_SECRET_KEY');
  if (!key) throw fail(503, 'payments_off');
  const headers = { Authorization: 'Bearer ' + key, 'Stripe-Version': '2024-06-20' };
  let url = 'https://api.stripe.com/v1' + path, body;
  if (method === 'GET') { const q = form(params).toString(); if (q) url += '?' + q; }
  else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = form(params).toString(); }
  if (idem) headers['Idempotency-Key'] = idem;
  let r;
  try { r = await fetch(url, { method, headers, body }); }
  catch (e) { throw Object.assign(fail(502, 'stripe_unreachable'), { stripeStatus: 0, stripeMessage: '' }); }
  const d = await r.json().catch(() => ({}));
  if (r.ok) return d;
  if (r.status === 402 && d.error) return { error: d.error };   // declined card etc.
  // Anything else (bad request, not enough balance, Stripe down) throws. stripeMessage is Stripe's own
  // explanation, safe to show on the owner page; status 0 = no answer, so the request may still have gone through.
  throw Object.assign(fail(502, 'stripe_error'), { stripeStatus: r.status, stripeMessage: (d.error && d.error.message) || '' });
}

/** Checks a webhook's Stripe-Signature header. Returns the event, or null if it isn't from Stripe. */
export async function verifyWebhook(payload, header) {
  for (const name of ['STRIPE_WEBHOOK_SECRET', 'STRIPE_CONNECT_WEBHOOK_SECRET']) {
    const ev = await verifyWith(env(name), payload, header);
    if (ev) return ev;
  }
  return null;
}

async function verifyWith(secret, payload, header) {
  if (!secret || !header) return null;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k, v]));
  const sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return null;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(t + '.' + payload)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  const same = s => s.length === hex.length && [...s].reduce((acc, c, i) => acc | (c.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0;
  if (!sigs.some(same)) return null;
  try { return JSON.parse(payload); } catch { return null; }
}
