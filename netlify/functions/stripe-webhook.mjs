// Stripe tells Gleam when things finish, even if the customer closed the page:
//   setup_intent.succeeded         card saved → booking is sent to the detailer
//   payment_intent.succeeded/…     payment result recorded on the booking
//   account.updated                a detailer finished (or lost) payout setup
// Every call is checked against STRIPE_WEBHOOK_SECRET; anything else is refused.
import { json, isId, getItem, queryItems } from '../lib/wix.mjs';
import { verifyWebhook } from '../lib/stripe.mjs';
import { finishCardSetup, settle, syncListings, payoutsReady } from '../lib/payments.mjs';
import { bookingAlerts } from '../lib/alerts.mjs';

async function booking(id) {
  if (!isId(String(id || ''))) return null;
  try { return (await getItem('BookingRequests', id)) || null; } catch (e) { return null; }
}

export default async (req, ctx) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const ev = await verifyWebhook(await req.text(), req.headers.get('stripe-signature'));
  if (!ev) return json(400, { error: 'bad_signature' });
  const o = (ev.data || {}).object || {};
  try {
    if (ev.type === 'setup_intent.succeeded') {
      const id = (o.metadata || {}).bookingId, v = await booking(id);
      if (v && v.setupIntentId === o.id) {
        const r = await finishCardSetup(id, v);
        if (r.changed) { let d = {}; try { d = (await getItem('Detailers', v.detailerId)) || {}; } catch (e) {} await bookingAlerts(ctx, r.v, d); }
      }
    } else if (ev.type === 'payment_intent.succeeded' || ev.type === 'payment_intent.payment_failed' || ev.type === 'payment_intent.processing') {
      const id = (o.metadata || {}).bookingId, v = await booking(id);
      // Only the booking's latest payment counts, and a paid booking is never moved back.
      if (v && v.paymentIntentId === o.id && v.paymentStatus !== 'paid') await settle(id, v, o, o.last_payment_error);
    } else if (ev.type === 'account.updated') {
      const apps = await queryItems('DetailerApplications', { filter: { stripeAccountId: o.id }, paging: { limit: 20 } });
      await syncListings(apps.map(x => x.id), payoutsReady(o));
    }
  } catch (e) {
    return json(500, { error: 'retry' });   // Stripe retries later
  }
  return json(200, { received: true });
};

export const config = { path: '/api/stripe-webhook' };
