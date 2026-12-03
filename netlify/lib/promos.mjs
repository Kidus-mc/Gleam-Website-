// Server side of detailers' promotions. The rules themselves live in /js/gleam-promos.js,
// shared with the booking page so both work out the same price.
import '../../js/gleam-promos.js';
import { queryItems } from './wix.mjs';

export const P = globalThis.GleamPromos;
export const today = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);   // US Eastern-ish

/** Has this customer never booked this detailer before? Declined requests and unsent ones (no card) don't count. */
export async function firstTimeWith(member, detailerId) {
  const or = [{ memberId: member.id }];
  if (member.email) or.push({ memberEmail: member.email });
  const rows = await queryItems('BookingRequests', { filter: { detailerId, $or: or, status: { $in: ['new', 'confirmed', 'completed'] } }, paging: { limit: 20 } });
  return !rows.some(r => (r.data || {}).paymentStatus !== 'awaiting_card');
}
