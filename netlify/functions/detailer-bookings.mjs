// Booking requests sent to the logged-in detailer, and Confirm / Decline.
// A detailer only ever sees and changes requests for their own listings.
import { handle, memberFrom, sameOrigin, json, isId, queryItems, getItem, replaceItem, listingsForMember } from '../lib/wix.mjs';
import { sendEmail, sendText, quietly } from '../lib/notify.mjs';
import { FEE_RATE } from '../lib/stripe.mjs';
import { CHARGE_AFTER_MS } from '../lib/payments.mjs';

const r2 = x => Math.round(x * 100) / 100;
const money = v => '$' + (Math.round(v * 100) % 100 ? v.toFixed(2) : Math.round(v));
// A booking still waiting for the customer's card hasn't been sent yet.
const sent = v => v.paymentStatus !== 'awaiting_card';

const ACTIONS = { confirm: 'confirmed', decline: 'declined', done: 'completed' };
const ALLOWED = { confirm: ['new'], decline: ['new', 'confirmed'], done: ['confirmed'] };
// Mark done needs 1–6 photos of the finished job, uploaded to Gleam's Wix media first.
const MAX_PHOTOS = 6;
const photoUrl = u => typeof u === 'string' && u.length < 400 && /^https:\/\/static\.wixstatic\.com\/media\/[\w.~%-]+$/.test(u);

export default handle(async (req, ctx) => {
  sameOrigin(req);
  const member = await memberFrom(req);
  const mine = await listingsForMember(member);
  const ids = mine.map(l => l.id);

  if (req.method === 'GET') {
    if (!ids.length) return json(200, { detailer: false, items: [] });
    const found = await queryItems('BookingRequests', {
      filter: { detailerId: { $in: ids } }, sort: [{ fieldName: '_createdDate', order: 'DESC' }], paging: { limit: 100 } });
    const items = found.filter(x => sent(x.data || {})).map(x => {
      const v = x.data || {};
      const viaGleam = !!v.paymentStatus && v.paymentStatus !== 'in_person';
      return { _id: x.id, _createdDate: v._createdDate, listing: v.detailerName, package: v.package, addons: v.addons, total: v.total, discount: Number(v.discount) || 0, promoLabel: v.promoLabel || '',
        preferredTime: v.preferredTime, preferredDate: v.preferredDate || '', preferredSlot: v.preferredSlot || '', status: v.status || 'new', serviceType: v.serviceType || 'mobile',
        customerName: v.customerName, phone: v.phone, email: v.email, address: v.address, zip: v.zip, notes: v.notes, shopName: v.shopName, shopAddress: v.shopAddress || '', statusChangedAt: v.statusChangedAt || '', donePhotos: Array.isArray(v.donePhotos) ? v.donePhotos : [],
        payment: viaGleam ? v.paymentStatus : 'in_person', tip: v.tip || 0,
        youGet: viaGleam ? r2((Number(v.total) || 0) * (1 - FEE_RATE) + (Number(v.tip) || 0)) : null };
    });
    return json(200, { detailer: true, items });
  }

  if (req.method !== 'POST') return json(405, { error: 'method' });
  const b = await req.json().catch(() => ({}));
  const id = String(b.id || ''), action = String(b.action || '');
  if (!isId(id) || !ACTIONS[action]) return json(400, { error: 'bad_request' });

  let v;
  try { v = (await getItem('BookingRequests', id)) || {}; }
  catch (e) { if (e.status === 404) return json(404, { error: 'not_found' }); throw e; }
  if (!ids.includes(v.detailerId) || !sent(v)) return json(404, { error: 'not_found' });   // not this detailer's booking
  const from = v.status || 'new';
  if (!ALLOWED[action].includes(from)) return json(409, { error: 'already_' + from, status: from });

  let photos = [];
  if (action === 'done') {
    photos = [...new Set(Array.isArray(b.photos) ? b.photos : [])];
    if (!photos.length || photos.length > MAX_PHOTOS || !photos.every(photoUrl)) return json(400, { error: 'photos' });
  }
  const status = ACTIONS[action];
  const nv = { ...v, status, statusChangedAt: new Date().toISOString(), ...(photos.length ? { donePhotos: photos } : {}) };
  // Paid through Gleam: the customer gets 24 hours to add a tip; after that the card is charged without one.
  const charge = status === 'completed' && v.paymentStatus === 'card_saved';
  if (charge) nv.chargeDueAt = new Date(Date.now() + CHARGE_AFTER_MS).toISOString();
  await replaceItem('BookingRequests', id, nv);
  if (charge) {
    const who = String(v.detailerName || 'Your detailer'), head = who + ' finished your detail';
    const line = 'See photos of your car, add a tip and pay in your Gleam account. If you don’t pay, your card is charged ' + money(Number(v.total) || 0) + ' tomorrow, with no tip.';
    await quietly(ctx, [sendEmail(v.email, head, [head, '', line]), sendText(v.phone, 'Gleam: ' + head + '. ' + line + ' allgleam.netlify.app/account.html')]);
  }

  else if (status === 'completed') {
    const who = String(v.detailerName || 'Your detailer'), head = who + ' finished your detail';
    const line = 'See photos of your car in your Gleam account: allgleam.netlify.app/account.html';
    await quietly(ctx, [sendEmail(v.email, head, [head, '', line]), sendText(v.phone, 'Gleam: ' + head + '. ' + line)]);
  }

  // Let the customer know.
  if (status !== 'completed') {
    const who = String(v.detailerName || 'Your detailer'), when = v.preferredTime || 'the time you picked';
    const head = status === 'confirmed' ? who + ' confirmed your Gleam booking' : who + ' can’t make your Gleam booking';
    const line = status === 'confirmed'
      ? v.package + ' · ' + when + (v.serviceType === 'shop' ? ' · at ' + (v.shopName || 'the shop') : '') + '. Questions? Reply to ' + who + ' directly.'
      : 'They declined ' + v.package + ' for ' + when + '. You weren’t charged' + (v.paymentStatus === 'card_saved' ? ' and won’t be' : '') + '. Pick another detailer on Gleam.';
    await quietly(ctx, [sendEmail(v.email, head, [head, '', line]), sendText(v.phone, 'Gleam: ' + head + '. ' + line)]);
  }
  return json(200, { ok: true, status, ...(photos.length ? { donePhotos: photos } : {}) });
});

export const config = { path: '/api/detailer-bookings' };
