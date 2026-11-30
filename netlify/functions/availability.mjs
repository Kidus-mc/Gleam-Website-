// Detailers' hours.
//   GET ?detailer=<listing id>   public: weekly hours, days off and taken slots for the next 2 weeks
//                                (only dates and times, never who booked)
//   GET ?mine=1                  the logged-in detailer's own hours and days off
//   POST { hours, daysOff }      the logged-in detailer saves them on all their listings
import { handle, memberFrom, sameOrigin, json, isId, getItem, replaceItem, listingsForMember } from '../lib/wix.mjs';
import { SLOTS, cleanHours, hasHours, isoDate, takenSlots } from '../lib/slots.mjs';

const today = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);   // US Eastern-ish "today"
const plus = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

export default handle(async req => {
  const url = new URL(req.url);
  if (req.method === 'GET' && url.searchParams.get('detailer')) {
    const id = url.searchParams.get('detailer');
    if (!isId(id)) return json(400, { error: 'bad_request' });
    let d;
    try { d = (await getItem('Detailers', id)) || {}; } catch (e) { if (e.status === 404) return json(404, { error: 'not_found' }); throw e; }
    const from = plus(today(), -1), to = plus(from, 16);
    const busy = await takenSlots(id, from, to);
    return json(200, { slots: SLOTS, hours: hasHours(d.hours) ? cleanHours(d.hours) : null,
      daysOff: (Array.isArray(d.daysOff) ? d.daysOff : []).filter(x => x >= from && x <= to), busy });
  }

  sameOrigin(req);
  const member = await memberFrom(req);
  const listings = await listingsForMember(member);
  if (!listings.length) return json(403, { error: 'not_detailer' });

  if (req.method === 'GET') {
    const d = listings[0];
    return json(200, { slots: SLOTS, hours: hasHours(d.hours) ? cleanHours(d.hours) : null,
      daysOff: (Array.isArray(d.daysOff) ? d.daysOff : []).filter(x => x >= today()) });
  }
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const b = await req.json().catch(() => ({}));
  const hours = b.hours === null ? null : cleanHours(b.hours);
  const t = today(), last = plus(t, 365);
  const daysOff = [...new Set((Array.isArray(b.daysOff) ? b.daysOff : []).map(isoDate).filter(x => x && x >= t && x <= last))].sort().slice(0, 60);
  for (const { id, ...data } of listings) {
    await replaceItem('Detailers', id, { ...data, hours: hours && hasHours(hours) ? hours : null, daysOff });
  }
  return json(200, { ok: true, hours: hours && hasHours(hours) ? hours : null, daysOff });
});

export const config = { path: '/api/availability' };
