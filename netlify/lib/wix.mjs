// Shared server helpers for Gleam's Netlify functions.
// The Wix client secret lives ONLY in Netlify's environment variables (WIX_CLIENT_SECRET), never in the site code.

import { alertOwner, WHY } from './ops.mjs';

const fail = (status, code) => Object.assign(new Error(code), { status, code });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- Requests and responses ---------- */

export const json = (status, obj) => new Response(JSON.stringify(obj), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

// Wraps a function so any thrown { status, code } becomes a JSON error response.
// Server-side failures (5xx) are logged and emailed to the owner straight away.
export const handle = fn => async (req, ctx) => {
  try { return await fn(req, ctx); }
  catch (e) {
    const status = e.status || 500, code = e.code || 'server_error';
    if (status >= 500) {
      let where = '';
      try { where = req.method + ' ' + new URL(req.url).pathname; } catch {}
      console.error('[gleam] ' + where + ' failed: ' + code, e && e.stack ? e.stack : e);
      alertOwner(ctx, code + ' ' + where, 'Problem: ' + where + ' is failing (' + code + ')',
        [WHY[code] || WHY.server_error, 'Customers see an error on that step until this clears.', code === 'server_error' ? 'Error: ' + String(e && e.message || e).slice(0, 300) : '']);
    }
    return json(status, { error: code });
  }
};

// Only accept calls made from Gleam's own pages.
export function sameOrigin(req) {
  const o = req.headers.get('origin');
  if (o && new URL(o).host !== new URL(req.url).host) throw fail(403, 'forbidden');
}

export const clip = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
export const LINK = /(https?:\/\/|www\.)/i;
export const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
export const isId = v => /^[A-Za-z0-9-]{8,64}$/.test(v);   // Wix item IDs

/* ---------- Who is calling (Supabase login) ---------- */

// Supabase handles Gleam logins. These two values are public (they're also in the pages).
export const SUPABASE_URL = 'https://huskusxmuyxiucufcmkv.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_rsLVPdoFlMhH4_k4khm4MA_YW25zBRS';

// Asks Supabase to confirm the person's own login token. A confirmed token is remembered for 60 seconds
// (and identical checks running at the same moment share one call), so a page that makes several API
// calls doesn't ask Supabase each time. Supabase being down is reported as an outage, not a bad login.
const MEMBER_TTL = 60_000;
const members = new Map();   // token -> { at, p: Promise<member> }
export async function memberFrom(req) {
  const raw = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!raw || raw.length > 4000) throw fail(401, 'login_required');
  const hit = members.get(raw);
  if (hit && Date.now() - hit.at < MEMBER_TTL) return hit.p;
  const p = (async () => {
    let r;
    try { r = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + raw } }); }
    catch { throw fail(503, 'auth_down'); }
    if (r.status >= 500) throw fail(503, 'auth_down');
    if (!r.ok) throw fail(401, 'login_required');
    const u = await r.json().catch(() => null);
    if (!u || !u.id) throw fail(401, 'login_required');
    return { id: u.id, email: String(u.email || '').toLowerCase() };
  })();
  if (members.size > 5000) members.clear();
  members.set(raw, { at: Date.now(), p });
  p.catch(() => members.delete(raw));   // only good answers are remembered
  return p;
}

/* ---------- Calling Wix as the site owner ---------- */

const WIX = 'https://www.wixapis.com';
const CLIENT_ID = 'ea2ece4b-eb1c-48a5-aae5-b77fd4593c4b'; // public Wix client ID
const ITEMS = '/wix-data/v2/items';

// One Wix login shared by every request on this server. Requests that arrive together while it's being
// fetched wait for the same one, instead of each asking Wix for its own (100 at once used to make 100).
let admin = null, adminPending = null;
async function adminToken() {
  if (admin && admin.exp > Date.now() + 60_000) return admin.token;
  if (adminPending) return adminPending;
  adminPending = (async () => {
    const secret = process.env.WIX_CLIENT_SECRET;
    if (!secret) throw fail(503, 'not_configured');
    let r;
    for (let n = 0; ; n++) {
      try { r = await fetch(WIX + '/oauth2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: secret }),
      }); } catch { r = null; }
      if (r && (r.ok || (r.status < 500 && r.status !== 429)) || n >= 2) break;
      await sleep(backoff(n));
    }
    if (!r) throw fail(503, 'wix_down');
    if (!r.ok) throw fail(503, r.status >= 500 || r.status === 429 ? 'wix_down' : 'not_configured');
    const d = await r.json();
    admin = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
    return admin.token;
  })();
  try { return await adminPending; } finally { adminPending = null; }
}

// Wait before a retry: about 0.25s, then 0.6s, then 1.3s, with randomness so retries don't line up.
const backoff = n => 250 * Math.pow(2.3, n) * (0.6 + Math.random() * 0.8);

// Only ever used after the caller has been checked.
// Busy (429) and temporary failures (5xx, network) are retried up to 3 times. New items (POST) are only
// retried here when Wix refused them outright (429); insertItem handles the "did it save?" case itself,
// so a save that may have gone through is never saved twice. Reads, replaces and deletes are safe to repeat.
export async function wixAdmin(path, body, method = 'POST') {
  const isRead = method === 'GET' || method === 'PUT' || method === 'DELETE' || path.endsWith('/query');
  for (let n = 0; ; n++) {
    let r = null;
    try {
      r = await fetch(WIX + path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: await adminToken() },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) { if (e && e.status) throw e; }
    if (r && r.ok) return r.json().catch(() => null);
    if (r && r.status === 404) throw fail(404, 'wix_error');
    if (r && r.status === 401) admin = null;   // login expired early: get a fresh one on the retry
    const retry = n < 3 && (!r ? isRead : r.status === 429 || r.status === 401 || (isRead && r.status >= 500));
    if (!retry) throw fail(502, !r ? 'wix_down' : r.status === 429 ? 'wix_busy' : 'wix_error');
    await sleep(backoff(n));
  }
}

// Item helpers for Wix's data lists ("collections").
const itemPath = (collection, id) => ITEMS + '/' + encodeURIComponent(id) + (collection ? '?dataCollectionId=' + collection : '');

/** Raw Wix items ({ id, data }) matching a Wix query object. */
export const queryItems = async (collection, query) =>
  (await wixAdmin(ITEMS + '/query', { dataCollectionId: collection, query })).dataItems || [];

/** One item's data. Throws { status: 404 } if it doesn't exist. */
export const getItem = async (collection, id) =>
  (await wixAdmin(itemPath(collection, id), undefined, 'GET')).dataItem.data;

// Every new item carries a one-off saveKey. If Wix errors or the connection drops mid-save, we look the
// key up: found means it did save (use it), not found means it didn't (try again, up to 2 more times).
export async function insertItem(collection, data) {
  const saveKey = crypto.randomUUID();
  for (let n = 0; ; n++) {
    try { return await wixAdmin(ITEMS, { dataCollectionId: collection, dataItem: { data: { ...data, saveKey } } }); }
    catch (e) {
      if (!e || e.status !== 502 || n >= 2) throw e;
      const [found] = await queryItems(collection, { filter: { saveKey }, paging: { limit: 1 } });
      if (found) return { dataItem: found };
      await sleep(backoff(n));
    }
  }
}

/** Replaces an item's whole data. Wix sets its own created/updated dates, so those are left out. */
export const replaceItem = (collection, id, data) => {
  const d = { ...data };
  delete d._createdDate; delete d._updatedDate;
  return wixAdmin(itemPath('', id), { dataCollectionId: collection, dataItem: { id, data: d } }, 'PUT');
};

export const removeItem = (collection, id) => wixAdmin(itemPath(collection, id), undefined, 'DELETE');

/* ---------- Gleam's data ---------- */

// Filter matching things a member owns: by login ID, or by the email they logged in with or put on the item.
export function ownedBy(member) {
  const or = [{ memberId: member.id }];
  if (member.email) or.push({ memberEmail: member.email }, { email: member.email });
  return { $or: or };
}

/** How many items this member created in the last `ms` milliseconds (counts up to `limit`). Used to slow down floods. */
export async function recentCount(collection, memberId, ms, limit) {
  const since = new Date(Date.now() - ms).toISOString();
  return (await queryItems(collection, { filter: { memberId, _createdDate: { $gt: { $date: since } } }, paging: { limit } })).length;
}

/**
 * Settles a race AFTER saving: when many requests check "is there room?" at the same moment they all
 * see room, and all save. So, once our item is saved, this looks at every item matching `filter` in
 * the order Wix saved them, and keeps ours only if it is among the first `allowed`. Otherwise ours is
 * deleted and false is returned. `still` (optional) drops items that no longer count.
 */
export async function keptInFirst(collection, filter, myId, allowed, still = () => true) {
  const rows = (await queryItems(collection, { filter, sort: [{ fieldName: '_createdDate', order: 'ASC' }], paging: { limit: 100 } }))
    .filter(r => r.id === myId || still(r.data || {}));
  const at = d => Date.parse(d && d._createdDate && (d._createdDate.$date || d._createdDate)) || 0;
  rows.sort((a, b) => (at(a.data) - at(b.data)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rank = rows.findIndex(r => r.id === myId);
  if (rank === -1 || rank < allowed) return true;   // not visible yet: keep it (never lose a real booking)
  await removeItem(collection, myId);
  return false;
}

/** Runs the after-save checks; if they can't be completed, the new item is taken back out (best effort)
 *  so a request that answered "error" never leaves a booking behind. */
export async function settleOrUndo(collection, id, checks) {
  try { return await checks(); }
  catch (e) { await removeItem(collection, id).catch(() => {}); throw e; }
}

// A detailer's private contact details live on their application, never on the public listing.
export async function detailerContact(listing) {
  if (!listing || !listing.applicationId) return {};
  try {
    const a = (await getItem('DetailerApplications', listing.applicationId)) || {};
    return { email: String(a.email || a.memberEmail || ''), phone: String(a.phone || '') };
  } catch (e) { return {}; }
}

// The public listings that belong to this logged-in member (through their applications).
export async function listingsForMember(member) {
  const ids = (await queryItems('DetailerApplications', { filter: ownedBy(member), paging: { limit: 50 } })).map(x => x.id);
  if (!ids.length) return [];
  return (await queryItems('Detailers', { filter: { applicationId: { $in: ids } }, paging: { limit: 50 } }))
    .map(x => ({ id: x.id, ...(x.data || {}) }));
}

// Gleam's own team (owner, co-owners), kept in the admin-only Wix list "TeamRoles".
export async function teamRole(member) {
  if (!member || !member.email) return null;
  const v = ((await queryItems('TeamRoles', { filter: { email: member.email }, paging: { limit: 1 } }))[0] || {}).data || {};
  const role = String(v.role || '').toLowerCase();
  return role === 'owner' || role === 'co-owner' ? { role, name: String(v.name || '') } : null;
}
