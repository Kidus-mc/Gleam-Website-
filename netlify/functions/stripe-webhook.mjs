// Stripe tells Gleam when things finish, even if the customer closed the page:
//   setup_intent.succeeded         card saved → booking is sent to the detailer
//   payment_intent.succeeded/…     payment result recorded on the booking
//   charge.refunded                a refund (from the owner page or the Stripe Dashboard) is recorded on the booking
//   charge.dispute.created/…       a chargeback: recorded on the booking, and Gleam's team is emailed
//   account.updated                a detailer finished (or lost) payout setup (comes from the "Connected accounts" endpoint)
// Every call is checked against STRIPE_WEBHOOK_SECRET or STRIPE_CONNECT_WEBHOOK_SECRET; anything else is refused.
import { json, isId, getItem, queryItems } from '../lib/wix.mjs';
import { verifyWebhook } from '../lib/stripe.mjs';
import { finishCardSetup, settle, syncListings, payoutsReady, bookingByPayment, recordRefunds, recordDispute } from '../lib/payments.mjs';
import { bookingAlerts } from '../lib/alerts.mjs';
import { sendEmail, sendText, quietly, adminEmail, adminPhone } from '../lib/notify.mjs';

const money = n => '$' + (Math.round(n * 100) % 100 ? n.toFixed(2) : Math.round(n));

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
      // Only the booking's latest payment counts, and a paid (or refunded) booking is never moved back.
      // A booking with no payment recorded yet is one whose charge got no answer from Stripe: this is that answer.
      const mine = v && (v.paymentIntentId === o.id || (!v.paymentIntentId && v.chargeUnsure));
      if (mine && ['card_saved', 'failed', 'processing'].includes(v.paymentStatus)) await settle(id, { ...v, chargeUnsure: false }, o, o.last_payment_error);
    } else if (ev.type === 'charge.refunded') {
      const b = await bookingByPayment(o.payment_intent);
      if (b) await recordRefunds(b.id, b.v, o);
    } else if (ev.type.startsWith('charge.dispute.')) {
      const b = await bookingByPayment(o.payment_intent);
      if (b) {
        await recordDispute(b.id, b.v, o);
        if (ev.type === 'charge.dispute.created') {
          const due = o.evidence_details && o.evidence_details.due_by ? new Date(o.evidence_details.due_by * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'soon';
          const v = b.v, head = 'Chargeback: ' + (v.customerName || 'a customer') + ' disputed ' + money((o.amount || 0) / 100);
          await quietly(ctx, [
            sendEmail(adminEmail(), '[Gleam] ' + head, [head, '',
              'Booking: ' + (v.package || 'Detail') + ' with ' + (v.detailerName || 'detailer') + ' · ' + money(Number(v.amountPaid) || 0),
              'Reason: ' + String(o.reason || 'not given').replace(/_/g, ' '),
              'Respond by: ' + due + ' (Stripe Dashboard → Payments → Disputes). Job photos on the owner page help as evidence.',
              'Stripe has taken the amount plus a dispute fee from Gleam’s balance. If it was about the detailer’s work, use “Take back from detailer” on the owner page.']),
            sendText(adminPhone(), 'Gleam: ' + head + '. Respond in Stripe by ' + due + '.'),
          ]);
        }
      }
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
