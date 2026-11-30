// Customer payment steps for their own bookings:
//   card_saved  after the card form on the booking page succeeds → booking is sent to the detailer
//   setup       get a fresh card form for a booking still waiting for a card
//   pay         after the job is done: pay the price + an optional tip now
//   check       after an extra bank check (3-D Secure) on the page, record the result
import { handle, memberFrom, sameOrigin, json, isId, getItem } from '../lib/wix.mjs';
import { stripe, stripeOn, publishableKey } from '../lib/stripe.mjs';
import { startCardSetup, finishCardSetup, chargeBooking, settle } from '../lib/payments.mjs';
import { bookingAlerts } from '../lib/alerts.mjs';

const MAX_TIP = 500;

export default handle(async (req, ctx) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  sameOrigin(req);
  const member = await memberFrom(req);
  if (!stripeOn()) return json(503, { error: 'payments_off' });
  const b = await req.json().catch(() => ({}));
  const id = String(b.bookingId || ''), action = String(b.action || '');
  if (!isId(id)) return json(400, { error: 'bad_request' });

  let v;
  try { v = (await getItem('BookingRequests', id)) || {}; }
  catch (e) { if (e.status === 404) return json(404, { error: 'not_found' }); throw e; }
  const mine = v.memberId === member.id || (!!member.email && v.memberEmail === member.email);
  if (!mine) return json(404, { error: 'not_found' });

  if (action === 'setup') {
    if (v.paymentStatus !== 'awaiting_card') return json(409, { error: 'not_waiting' });
    return json(200, { clientSecret: await startCardSetup(id, v), publishableKey: publishableKey() });
  }

  if (action === 'card_saved') {
    const r = await finishCardSetup(id, v);
    if (!r.ok) return json(409, { error: 'card_not_saved' });
    if (r.changed) {
      let d = {};
      try { d = (await getItem('Detailers', v.detailerId)) || {}; } catch (e) { /* listing removed: still record the card */ }
      await bookingAlerts(ctx, r.v, d);
    }
    return json(200, { ok: true });
  }

  if (action === 'pay') {
    const tip = Number(b.tip) || 0;
    if (tip < 0 || tip > MAX_TIP) return json(400, { error: 'tip' });
    if (v.status !== 'completed') return json(409, { error: 'not_done' });
    if (v.paymentStatus === 'paid') return json(200, { result: 'paid' });
    if (v.paymentStatus === 'processing') return json(200, { result: 'processing' });
    const r = await chargeBooking(id, v, tip, false);
    if (r.result === 'not_due') return json(409, { error: 'not_due' });
    return json(200, { ...r, publishableKey: r.result === 'action' ? publishableKey() : undefined });
  }

  if (action === 'check') {
    if (!v.paymentIntentId) return json(409, { error: 'no_payment' });
    const pi = await stripe('/payment_intents/' + v.paymentIntentId, {}, { method: 'GET' });
    if ((pi.metadata || {}).bookingId !== id) return json(409, { error: 'no_payment' });
    const r = await settle(id, v, pi, pi.last_payment_error);
    return json(200, { result: r.result });
  }

  return json(400, { error: 'bad_request' });
});

export const config = { path: '/api/payments' };
