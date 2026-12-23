// Runs every hour. Jobs marked done more than 24 hours ago whose customer didn't add a tip
// are charged the price now, without a tip. If the card is declined, the customer is asked
// to pay from their Gleam account.
import { queryItems } from '../lib/wix.mjs';
import { stripeOn } from '../lib/stripe.mjs';
import { chargeBooking } from '../lib/payments.mjs';
import { sendEmail, sendText, quietly } from '../lib/notify.mjs';
import { PAUSED } from '../lib/paused.mjs';

export default async () => {
  if (PAUSED) return new Response('paused');
  if (!stripeOn()) return new Response('payments off');
  const now = new Date().toISOString();
  const due = await queryItems('BookingRequests', {
    filter: { status: 'completed', paymentStatus: 'card_saved', chargeDueAt: { $lt: now } }, paging: { limit: 25 } });
  let paid = 0, failed = 0;
  for (const x of due) {
    try {
      const r = await chargeBooking(x.id, x.data || {}, 0, true);
      if (r.result === 'paid') paid++;
      else if (r.result === 'failed' || r.result === 'action') {
        failed++;
        const v = x.data || {}, head = 'Your Gleam payment didn’t go through';
        const line = 'We couldn’t charge your card for ' + (v.package || 'your detail') + ' with ' + (v.detailerName || 'your detailer') + '. Open your Gleam account to pay.';
        await quietly(null, [sendEmail(v.email, head, [head, '', line]), sendText(v.phone, 'Gleam: ' + line + ' allgleam.netlify.app/account.html')]);
      }
    } catch (e) { failed++; }
  }
  return new Response(JSON.stringify({ due: due.length, paid, failed }));
};

export const config = { schedule: '@hourly' };
