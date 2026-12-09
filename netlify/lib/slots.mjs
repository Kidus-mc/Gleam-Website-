// The start times customers can pick (must match TIMES on the booking page), and helpers for
// detailers' weekly hours. hours = { "0": ["9:30 AM", …], … "6": […] } by weekday, 0 = Sunday.
// No hours saved = the detailer takes any time (how Gleam worked before hours existed).
import { queryItems } from './wix.mjs';

export const SLOTS = ['8:00 AM', '9:30 AM', '10:30 AM', '12:00 PM', '1:00 PM', '2:30 PM', '4:00 PM', '5:30 PM'];
export const isoDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : '';
export const weekday = iso => new Date(iso + 'T12:00:00Z').getUTCDay();
export const hasHours = h => !!h && typeof h === 'object' && Object.values(h).some(v => Array.isArray(v) && v.length);

/** Cleans hours from a form: only real weekdays and real slots, in order. */
export function cleanHours(h) {
  const out = {};
  for (let d = 0; d < 7; d++) {
    const v = h && Array.isArray(h[d]) ? h[d] : (h && Array.isArray(h[String(d)]) ? h[String(d)] : []);
    out[d] = SLOTS.filter(s => v.includes(s));
  }
  return out;
}

/** Can a customer book this detailer at this date and slot ('any' = any time that day)? */
export function openAt(listing, date, slot) {
  const off = Array.isArray(listing.daysOff) ? listing.daysOff : [];
  if (off.includes(date)) return false;
  if (!hasHours(listing.hours)) return true;
  const day = listing.hours[weekday(date)] || [];
  return slot === 'any' ? day.length > 0 : day.includes(slot);
}

/** Slots already taken by other customers ("2026-12-02|10:30 AM"). A booking still waiting for its
 *  card holds its slot for 30 minutes. */
export async function takenSlots(detailerId, fromIso, toIso) {
  const rows = await queryItems('BookingRequests', {
    filter: { detailerId, preferredDate: { $gte: fromIso, $lte: toIso }, status: { $in: ['new', 'confirmed'] } }, paging: { limit: 200 } });
  return rows.map(r => r.data || {})
    .filter(v => v.preferredSlot && v.preferredSlot !== 'any')
    .filter(holdsSlot)
    .map(v => v.preferredDate + '|' + v.preferredSlot);
}

/** Does this saved booking still hold its time? (A booking waiting for its card lets go after 30 minutes.) */
export function holdsSlot(v) {
  if (!['new', 'confirmed'].includes(v.status)) return false;
  return v.paymentStatus !== 'awaiting_card' || Date.parse(v._createdDate && (v._createdDate.$date || v._createdDate)) > Date.now() - 30 * 60_000;
}
