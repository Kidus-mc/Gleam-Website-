// Saves a booking request. The price is worked out HERE from the detailer's own listing,
// so nothing the customer's browser sends can change it.
import { handle, memberFrom, sameOrigin, json, clip, LINK, isEmail, isId, getItem, insertItem, recentCount, keptInFirst, settleOrUndo } from '../lib/wix.mjs';
import { bookingAlerts } from '../lib/alerts.mjs';
import { SLOTS, openAt, takenSlots, holdsSlot } from '../lib/slots.mjs';
import { stripeOn, publishableKey } from '../lib/stripe.mjs';
import { payAccountFor, customerFor, startCardSetup } from '../lib/payments.mjs';
import { P, today, firstTimeWith } from '../lib/promos.mjs';

const PRICE_KEY = { exterior: 'priceExterior', interior: 'priceInterior', full: 'priceFull' };
const NAMES = { exterior: 'Exterior', interior: 'Interior', full: 'Full Detail', addons: 'Add-ons' };
const FEE_RATE = 0;       // customers pay no service fee (Gleam's cut comes from the detailer's side, see lib/stripe.mjs)
const MAX_PER_HOUR = 5;   // booking requests per member
const r2 = x => Math.round(x * 100) / 100;
const money = v => '$' + (Math.round(v * 100) % 100 ? v.toFixed(2) : Math.round(v));

export default handle(async (req, ctx) => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  sameOrigin(req);
  const member = await memberFrom(req);
  const b = await req.json().catch(() => ({}));

  const pkg = String(b.package || '');
  if (!NAMES[pkg]) return json(400, { error: 'package' });
  const detailerId = clip(b.detailerId, 64);
  if (!isId(detailerId)) return json(400, { error: 'detailer' });
  const customerName = clip(b.customerName, 80), phone = clip(b.phone, 30), email = clip(b.email, 120);
  const address = clip(b.address, 150), zip = clip(b.zip, 5), preferredTime = clip(b.preferredTime, 80), notes = clip(b.notes, 500);
  const serviceType = b.serviceType === 'shop' ? 'shop' : 'mobile';
  // The day and time picked, as data the detailer page can sort by (the label above is for people).
  const preferredDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.preferredDate || '')) ? String(b.preferredDate) : '';
  const daysAway = preferredDate ? (Date.parse(preferredDate + 'T12:00:00Z') - Date.now()) / 864e5 : 0;
  if (preferredDate && !(daysAway > -2 && daysAway < 60)) return json(400, { error: 'date' });
  const preferredSlot = b.preferredSlot === 'any' || SLOTS.includes(b.preferredSlot) ? b.preferredSlot : '';
  const digits = phone.replace(/\D/g, '');
  if (customerName.length < 2 || LINK.test(customerName)) return json(400, { error: 'name' });
  if (digits.length < 10 || digits.length > 15) return json(400, { error: 'phone' });
  if (email && !isEmail(email)) return json(400, { error: 'email' });
  if (serviceType === 'mobile' && (address.length < 6 || LINK.test(address))) return json(400, { error: 'address' });
  if (zip && !/^\d{5}$/.test(zip)) return json(400, { error: 'zip' });
  if (LINK.test(notes) || LINK.test(preferredTime)) return json(400, { error: 'links' });

  // The real prices come from the detailer's listing, which only Gleam can edit.
  let d;
  try { d = await getItem('Detailers', detailerId); }
  catch (e) { if (e.status === 404) return json(400, { error: 'detailer' }); throw e; }
  // Mobile (detailer drives to the customer) and/or a shop the customer visits.
  const offersMobile = d.serviceShop ? !!d.serviceMobile : true;
  const offersShop = !!(d.serviceShop && d.shopAddress);
  if (serviceType === 'mobile' && !offersMobile) return json(400, { error: 'not_mobile' });
  if (serviceType === 'shop' && !offersShop) return json(400, { error: 'not_shop' });
  const shopAddress = offersShop ? [d.shopAddress, [d.shopCity, d.shopState].filter(Boolean).join(', '), d.shopZip].filter(Boolean).join(', ') : '';

  const adds = (Array.isArray(d.addons) ? d.addons : []).filter(a => a && a.name && +a.price > 0);
  const idx = [...new Set((Array.isArray(b.addons) ? b.addons : []).map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < adds.length);
  const picked = idx.map(i => adds[i]);
  let base = 0;
  if (pkg !== 'addons') { base = +d[PRICE_KEY[pkg]]; if (!(base > 0)) return json(400, { error: 'not_offered' }); }
  else if (!picked.length) return json(400, { error: 'pick_addon' });
  const subtotal = r2(base + picked.reduce((s, a) => s + +a.price, 0));
  // The detailer's own promotion, if one fits (the best one; they don't stack).
  const promos = P.live(d.promos, today());
  const firstTime = promos.some(p => p.first) ? await firstTimeWith(member, detailerId) : null;
  const deal = P.best(promos, { pkg, subtotal, date: preferredDate, today: today(), firstTime });
  const discount = deal ? deal.off : 0;
  const serviceFee = r2((subtotal - discount) * FEE_RATE), total = r2(subtotal - discount + serviceFee);

  if (await recentCount('BookingRequests', member.id, 3600_000, MAX_PER_HOUR) >= MAX_PER_HOUR) return json(429, { error: 'too_many' });

  // The detailer's hours: refuse a closed day or time, and a slot someone else already has.
  if (preferredDate && preferredSlot) {
    if (!openAt(d, preferredDate, preferredSlot)) return json(409, { error: 'slot_closed' });
    if (preferredSlot !== 'any' && (await takenSlots(detailerId, preferredDate, preferredDate)).includes(preferredDate + '|' + preferredSlot))
      return json(409, { error: 'slot_taken' });
  }

  // Detailers who finished payout setup get paid through Gleam: the customer saves a card first, and
  // the detailer is only alerted once it's saved (see /api/payments). Everyone else: as before.
  const payAccount = stripeOn() ? await payAccountFor(d) : '';
  const v = {
    customerName, phone, email, address: serviceType === 'mobile' ? address : '', zip, preferredTime, preferredDate, preferredSlot, notes,
    serviceType, ...(serviceType === 'shop' ? { shopName: String(d.shopName || ''), shopAddress } : {}),
    package: NAMES[pkg], detailerId, detailerName: String(d.name || ''),
    price: base, addons: picked.map(a => a.name + ' ' + money(+a.price)).join(' · '),
    subtotal, ...(deal ? { discount, promoId: deal.promo.id, promoLabel: P.label(deal.promo, { noEnd: true }) } : {}), serviceFee, total, status: 'new', memberId: member.id, memberEmail: member.email, checkedBy: 'server',
    paymentStatus: payAccount ? 'awaiting_card' : 'in_person',
  };
  if (payAccount) { v.payAccount = payAccount; v.stripeCustomerId = await customerFor(member); }
  const made = await insertItem('BookingRequests', v);
  const id = made.dataItem.id;
  // The checks above can all pass for many people at the same moment, so settle it now that it's saved:
  // the first booking saved for a time gets it, and one account gets at most MAX_PER_HOUR an hour.
  const since = new Date(Date.now() - 3600_000).toISOString();
  const lost = await settleOrUndo('BookingRequests', id, async () => {
    if (preferredDate && preferredSlot && preferredSlot !== 'any' &&
        !(await keptInFirst('BookingRequests', { detailerId, preferredDate, preferredSlot }, id, 1, holdsSlot))) return 'slot_taken';
    if (!(await keptInFirst('BookingRequests', { memberId: member.id, _createdDate: { $gt: { $date: since } } }, id, MAX_PER_HOUR))) return 'too_many';
    return '';
  });
  if (lost) return json(lost === 'slot_taken' ? 409 : 429, { error: lost });
  if (payAccount) {
    const clientSecret = await startCardSetup(id, v);
    return json(200, { ok: true, total, discount, pay: { bookingId: id, clientSecret, publishableKey: publishableKey() } });
  }
  await bookingAlerts(ctx, v, d);   // a failed alert never fails the booking
  return json(200, { ok: true, total, discount });
});

export const config = { path: '/api/book' };
