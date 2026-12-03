// Gleam's payment steps, shared by the booking, payments, webhook and auto-charge functions.
// Booking fields used: paymentStatus ('awaiting_card' → 'card_saved' → 'processing' → 'paid', or 'failed'),
// setupIntentId, paymentMethodId, stripeCustomerId, payAccount, chargeDueAt, tip, paymentIntentId,
// amountPaid, gleamFee, paidAt, chargeAttempts.
import { queryItems, getItem, insertItem, replaceItem } from './wix.mjs';
import { stripe, cents, FEE_RATE } from './stripe.mjs';

/** A detailer's Stripe account can receive money. */
export const payoutsReady = a => !!a && !!a.payouts_enabled && (a.capabilities || {}).transfers === 'active';

// Keeps the public listings' "payoutsReady" flag in step with Stripe (only true/false is public).
export async function syncListings(appIds, isReady) {
  if (!appIds.length) return;
  const listings = await queryItems('Detailers', { filter: { applicationId: { $in: appIds } }, paging: { limit: 50 } });
  for (const l of listings) if (!!(l.data || {}).payoutsReady !== isReady) await replaceItem('Detailers', l.id, { ...l.data, payoutsReady: isReady });
}

export const CHARGE_AFTER_MS = 24 * 3600_000;   // no tip chosen by then → charged without one

/** The detailer's Stripe account for a listing, if they finished payout setup. */
export async function payAccountFor(listing) {
  if (!listing || !listing.payoutsReady || !listing.applicationId) return '';
  try { return String(((await getItem('DetailerApplications', listing.applicationId)) || {}).stripeAccountId || ''); }
  catch (e) { return ''; }
}

/** The member's Stripe customer, created once and kept on their (admin-only) profile. */
export async function customerFor(member) {
  const [item] = await queryItems('MemberProfiles', { filter: { memberId: member.id }, sort: [{ fieldName: '_updatedDate', order: 'DESC' }], paging: { limit: 1 } });
  const have = item && item.data && item.data.stripeCustomerId;
  if (have) return have;
  const c = await stripe('/customers', { email: member.email || undefined, metadata: { memberId: member.id } }, { idem: 'customer-' + member.id });
  if (item) await replaceItem('MemberProfiles', item.id, { ...item.data, stripeCustomerId: c.id });
  else await insertItem('MemberProfiles', { memberId: member.id, memberEmail: member.email, stripeCustomerId: c.id });
  return c.id;
}

/** Starts saving a card for a booking. Returns the client secret the booking page needs. */
export async function startCardSetup(id, v) {
  if (v.setupIntentId) {
    const old = await stripe('/setup_intents/' + v.setupIntentId, {}, { method: 'GET' });
    if (old.status !== 'canceled' && old.status !== 'succeeded') return old.client_secret;
  }
  const si = await stripe('/setup_intents', {
    customer: v.stripeCustomerId, usage: 'off_session', payment_method_types: ['card'],
    metadata: { bookingId: id }, description: 'Gleam booking ' + id,
  }, { idem: 'setup-' + id + '-' + (v.setupAttempts || 0) });
  await replaceItem('BookingRequests', id, { ...v, setupIntentId: si.id, setupAttempts: (v.setupAttempts || 0) + 1 });
  return si.client_secret;
}

/** After the card form succeeds: checks with Stripe and stores the card on the booking. */
export async function finishCardSetup(id, v) {
  if (v.paymentStatus !== 'awaiting_card' || !v.setupIntentId) return { v, ok: v.paymentStatus !== 'awaiting_card', changed: false };
  const si = await stripe('/setup_intents/' + v.setupIntentId, {}, { method: 'GET' });
  if (si.status !== 'succeeded' || !si.payment_method || (si.metadata || {}).bookingId !== id) return { v, ok: false };
  const nv = { ...v, paymentStatus: 'card_saved', paymentMethodId: String(si.payment_method), cardSavedAt: new Date().toISOString() };
  await replaceItem('BookingRequests', id, nv);
  return { v: nv, ok: true, changed: true };   // changed: this call saved it, so it sends the booking alerts
}

/**
 * Charges a finished job: price + tip, in one payment, sent to the detailer minus Gleam's fee.
 * offSession = the customer isn't on the page (the 24-hour auto-charge).
 * Returns { result: 'paid' | 'processing' | 'action' | 'failed', clientSecret?, message? }.
 */
export async function chargeBooking(id, v, tip, offSession) {
  if (v.status !== 'completed' || !['card_saved', 'failed'].includes(v.paymentStatus)) return { result: 'not_due' };
  if (!v.paymentMethodId || !v.stripeCustomerId || !v.payAccount) return { result: 'not_due' };
  const price = Number(v.total) || 0;
  // After a charge that got no answer from Stripe, the retry must send exactly the same request (same tip,
  // same idempotency key): if the first one did go through, Stripe hands back that payment instead of charging twice.
  const unsure = v.chargeUnsure === true;
  const t = unsure ? Number(v.tip) || 0 : Math.max(0, Math.round((Number(tip) || 0) * 100) / 100);
  const amount = cents(price + t), fee = cents(price * FEE_RATE);
  if (!(amount >= 50)) return { result: 'not_due' };
  const attempt = unsure ? (v.chargeAttempts || 1) : (v.chargeAttempts || 0) + 1;
  const before = v.paymentStatus;
  // Mark it first, so a second click or the hourly job can't start another charge at the same time.
  await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'processing', tip: t, chargeAttempts: attempt });
  let pi;
  try { pi = await stripe('/payment_intents', {
    amount, currency: 'usd', customer: v.stripeCustomerId, payment_method: v.paymentMethodId, payment_method_types: ['card'],
    confirm: true, off_session: offSession ? true : undefined,
    application_fee_amount: fee, transfer_data: { destination: v.payAccount },
    description: 'Gleam: ' + (v.package || 'Detail') + ' with ' + (v.detailerName || 'your detailer') + (t ? ' + tip' : ''),
    statement_descriptor_suffix: 'GLEAM',
    metadata: { bookingId: id, tip: String(t), price: String(price) },
  }, { idem: 'charge-' + id + '-' + attempt }); }
  catch (e) {
    // Stripe errored or didn't answer. Put the booking back so it can be paid again (it used to stay
    // "processing" forever), and remember to retry with the same request in case this one went through.
    await replaceItem('BookingRequests', id, { ...v, paymentStatus: before, tip: t, chargeAttempts: attempt, chargeUnsure: true,
      paymentError: e.stripeStatus ? 'stripe_' + e.stripeStatus : 'stripe_unreachable' });
    return { result: 'failed', message: 'We couldn’t reach the payment service. Please try again in a minute.' };
  }
  const intent = pi.error ? pi.error.payment_intent : pi;
  const base = { ...v, tip: t, chargeAttempts: attempt, chargeUnsure: false, paymentIntentId: intent ? intent.id : (v.paymentIntentId || '') };
  if (pi.error && !intent) {
    await replaceItem('BookingRequests', id, { ...base, paymentStatus: 'failed', paymentError: String(pi.error.code || 'card_error') });
    return { result: 'failed', message: pi.error.message };
  }
  return settle(id, base, intent, pi.error);
}

/** Records what happened to a payment (also used by the webhook). */
export async function settle(id, v, intent, err) {
  const s = intent && intent.status;
  if (s === 'succeeded') {
    await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'paid', paymentIntentId: intent.id, amountPaid: intent.amount / 100,
      gleamFee: (intent.application_fee_amount || 0) / 100, paidAt: new Date().toISOString(), paymentError: '' });
    return { result: 'paid' };
  }
  if (s === 'processing') { await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'processing', paymentIntentId: intent.id }); return { result: 'processing' }; }
  if (s === 'requires_action') {
    await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'failed', paymentIntentId: intent.id, paymentError: 'authentication_required' });
    return { result: 'action', clientSecret: intent.client_secret };
  }
  await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'failed', paymentIntentId: intent ? intent.id : '',
    paymentError: String((err && (err.decline_code || err.code)) || s || 'failed') });
  return { result: 'failed', message: err && err.message };
}

// ---------- Refunds and disputes ----------
// Gleam is the seller on every charge, so refunds and chargebacks come out of Gleam's Stripe balance first.
//   who = 'detailer'  the detailer's share is pulled back from their Stripe account and Gleam's 10% is refunded too
//                     (the default: the customer gets back what they paid, and nobody keeps money for that part)
//   who = 'gleam'     Gleam pays the refund out of its own balance; the detailer keeps what they were paid

const REFUNDABLE = ['paid', 'partially_refunded'];
export const refundLeft = v => Math.max(0, Math.round(((Number(v.amountPaid) || 0) - (Number(v.refundedAmount) || 0)) * 100) / 100);

/** Refunds part or all of a paid booking. amount in dollars (empty = everything left). Returns { ok } or { error }. */
export async function refundBooking(id, v, { amount, who = 'detailer', by = '' } = {}) {
  if (!REFUNDABLE.includes(v.paymentStatus) || !v.paymentIntentId) return { error: 'not_paid' };
  const left = refundLeft(v);
  const dollars = amount === undefined || amount === null || amount === '' ? left : Math.round(Number(amount) * 100) / 100;
  if (!(dollars > 0) || dollars > left) return { error: 'amount', left };
  const n = (Array.isArray(v.refunds) ? v.refunds.length : 0) + 1;
  const r = await stripe('/refunds', {
    payment_intent: v.paymentIntentId, amount: cents(dollars), reason: 'requested_by_customer',
    reverse_transfer: who === 'detailer' ? true : undefined, refund_application_fee: who === 'detailer' ? true : undefined,
    metadata: { bookingId: id, who, by },
  }, { idem: 'refund-' + id + '-' + n });
  if (r.error) return { error: 'stripe', message: r.error.message };
  const refunds = [...(Array.isArray(v.refunds) ? v.refunds : []), { id: r.id, amount: dollars, who, by, at: new Date().toISOString() }];
  const refundedAmount = Math.round(((Number(v.refundedAmount) || 0) + dollars) * 100) / 100;
  await replaceItem('BookingRequests', id, { ...v, refunds, refundedAmount,
    paymentStatus: refundedAmount >= (Number(v.amountPaid) || 0) ? 'refunded' : 'partially_refunded' });
  return { ok: true, refunded: dollars };
}

/** Webhook charge.refunded: also catches refunds made straight from the Stripe Dashboard. */
export async function recordRefunds(id, v, charge) {
  const total = (charge.amount_refunded || 0) / 100;
  if (!(total > (Number(v.refundedAmount) || 0))) return;
  await replaceItem('BookingRequests', id, { ...v, refundedAmount: total,
    paymentStatus: charge.refunded || total >= (Number(v.amountPaid) || 0) ? 'refunded' : 'partially_refunded' });
}

/** Webhook charge.dispute.*: keeps the chargeback's state on the booking. */
export async function recordDispute(id, v, d) {
  await replaceItem('BookingRequests', id, { ...v, disputeId: d.id, disputeStatus: d.status, disputeReason: d.reason || '',
    disputeAmount: (d.amount || 0) / 100, disputeDueBy: d.evidence_details && d.evidence_details.due_by ? new Date(d.evidence_details.due_by * 1000).toISOString() : (v.disputeDueBy || '') });
}

/**
 * After a chargeback the money comes out of Gleam's balance. This pulls the detailer's share back from them,
 * for disputes about the detailer's work. Only what's still with the detailer is taken, once per booking.
 */
export async function recoverFromDetailer(id, v, by = '') {
  if (!v.disputeId || !v.paymentIntentId) return { error: 'no_dispute' };
  if (v.disputeRecovered) return { error: 'already' };
  const pi = await stripe('/payment_intents/' + v.paymentIntentId, { expand: ['latest_charge'] }, { method: 'GET' });
  const tr = pi.latest_charge && pi.latest_charge.transfer;
  if (!tr) return { error: 'no_transfer' };
  const transfer = typeof tr === 'string' ? await stripe('/transfers/' + tr, {}, { method: 'GET' }) : tr;
  const left = (transfer.amount || 0) - (transfer.amount_reversed || 0);
  if (!(left > 0)) return { error: 'nothing_left' };
  const rev = await stripe('/transfers/' + transfer.id + '/reversals', { amount: left, metadata: { bookingId: id, disputeId: v.disputeId, by } },
    { idem: 'recover-' + id + '-' + v.disputeId });
  await replaceItem('BookingRequests', id, { ...v, disputeRecovered: left / 100, disputeRecoveredAt: new Date().toISOString(), disputeRecoveredBy: by, disputeReversalId: rev.id });
  return { ok: true, recovered: left / 100 };
}

/** The booking a payment belongs to, found by its PaymentIntent (works for Dashboard refunds too). */
export async function bookingByPayment(paymentIntentId) {
  if (!paymentIntentId) return null;
  const [x] = await queryItems('BookingRequests', { filter: { paymentIntentId: String(paymentIntentId) }, paging: { limit: 1 } });
  return x ? { id: x.id, v: x.data || {} } : null;
}
