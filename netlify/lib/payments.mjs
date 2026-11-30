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
  const t = Math.max(0, Math.round((Number(tip) || 0) * 100) / 100);
  const amount = cents(price + t), fee = cents(price * FEE_RATE);
  if (!(amount >= 50)) return { result: 'not_due' };
  const attempt = (v.chargeAttempts || 0) + 1;
  // Mark it first, so a second click or the hourly job can't start another charge at the same time.
  await replaceItem('BookingRequests', id, { ...v, paymentStatus: 'processing', tip: t, chargeAttempts: attempt });
  const pi = await stripe('/payment_intents', {
    amount, currency: 'usd', customer: v.stripeCustomerId, payment_method: v.paymentMethodId, payment_method_types: ['card'],
    confirm: true, off_session: offSession ? true : undefined,
    application_fee_amount: fee, transfer_data: { destination: v.payAccount },
    description: 'Gleam: ' + (v.package || 'Detail') + ' with ' + (v.detailerName || 'your detailer') + (t ? ' + tip' : ''),
    statement_descriptor_suffix: 'GLEAM',
    metadata: { bookingId: id, tip: String(t), price: String(price) },
  }, { idem: 'charge-' + id + '-' + attempt });
  const intent = pi.error ? pi.error.payment_intent : pi;
  const base = { ...v, tip: t, chargeAttempts: attempt, paymentIntentId: intent ? intent.id : (v.paymentIntentId || '') };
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
