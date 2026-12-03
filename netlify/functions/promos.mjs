// Detailers' own promotions (e.g. 15% off bookings over $200).
//   GET ?mine=1          the logged-in detailer's promotions
//   POST { promos }      the logged-in detailer saves them (up to 5) on all their listings
// Customers read them straight from the public listing; the booking server applies them (see book.mjs).
import { handle, memberFrom, sameOrigin, json, replaceItem, listingsForMember } from '../lib/wix.mjs';
import { P } from '../lib/promos.mjs';

export default handle(async req => {
  sameOrigin(req);
  const member = await memberFrom(req);
  const listings = await listingsForMember(member);
  if (!listings.length) return json(403, { error: 'not_detailer' });
  if (req.method === 'GET') return json(200, { promos: P.clean(listings[0].promos), max: P.MAX });
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const b = await req.json().catch(() => ({}));
  if (!Array.isArray(b.promos) || b.promos.length > P.MAX) return json(400, { error: 'promos' });
  const promos = P.clean(b.promos);
  for (const { id, ...data } of listings) await replaceItem('Detailers', id, { ...data, promos });
  return json(200, { ok: true, promos });
});

export const config = { path: '/api/promos' };
