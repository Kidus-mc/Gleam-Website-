// Gives a logged-in member a one-time link to upload ONE work photo into the
// "Detailer applications" folder of Gleam's Wix media.
// Capped per member so nobody can fill Gleam's media storage: an application takes at most 8 photos
// and 3 applications a day, so 40 photos a day leaves room for retries.
import { handle, memberFrom, sameOrigin, wixAdmin, json } from '../lib/wix.mjs';

const FOLDER = '2f1210d93e2b40ca89a8bd8ccccb6db8';
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' };
const MAX = 25 * 1024 * 1024;
const PER_DAY = 40;                       // photos actually uploaded per member in 24 hours
const BURST = 12, BURST_MS = 10 * 60_000; // upload links handed out per member in 10 minutes

// Short-term counter of links handed out (per server instance; the daily cap below is the real limit).
const recent = new Map(); // memberId -> [timestamps]
function tooFast(memberId) {
  const now = Date.now();
  const list = (recent.get(memberId) || []).filter(t => now - t < BURST_MS);
  if (list.length >= BURST) { recent.set(memberId, list); return true; }
  list.push(now);
  if (recent.size > 5000) recent.clear();
  recent.set(memberId, list);
  return false;
}

// How many photos this member uploaded into the folder in the last 24 hours.
// Every upload is labelled 'member-<id>' (see below). If Wix can't answer, uploads stay open
// rather than blocking real detailers; the burst limit still applies.
async function uploadedToday(memberId) {
  const label = 'member-' + memberId;
  const since = Date.now() - 86400_000;
  let count = 0, cursor = '';
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ parentFolderId: FOLDER, 'sort.fieldName': 'updatedDate', 'sort.order': 'DESC', 'paging.limit': '100' });
    if (cursor) q.set('paging.cursor', cursor);
    let d;
    try { d = await wixAdmin('/site-media/v1/files?' + q, undefined, 'GET'); } catch (e) { return 0; }
    const files = (d && d.files) || [];
    for (const f of files) {
      const touched = Date.parse(f.updatedDate || f.createdDate || '');
      if (touched && touched < since) return count;   // sorted newest first: everything after this is older
      if (Array.isArray(f.labels) && f.labels.includes(label)) count++;
      if (count >= PER_DAY) return count;
    }
    cursor = d && d.nextCursor && d.nextCursor.cursors && d.nextCursor.cursors.next;
    if (!cursor || !files.length) return count;
  }
  return count;
}

export default handle(async req => {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  sameOrigin(req);
  const member = await memberFrom(req);
  const b = await req.json().catch(() => ({}));
  const ext = TYPES[b.mimeType];
  const size = Number(b.sizeInBytes);
  if (!ext) return json(400, { error: 'type' });
  if (!(size > 0 && size <= MAX)) return json(400, { error: 'size' });
  if (tooFast(member.id)) return json(429, { error: 'too_many' });
  if (await uploadedToday(member.id) >= PER_DAY) return json(429, { error: 'too_many' });
  const fileName = 'work-' + member.id.slice(0, 8) + '-' + Date.now() + '.' + ext;
  const d = await wixAdmin('/site-media/v1/files/generate-upload-url', {
    mimeType: b.mimeType, fileName, sizeInBytes: String(size), parentFolderId: FOLDER, private: false,
    labels: ['gleam-application', 'member-' + member.id],
  });
  return json(200, { uploadUrl: d.uploadUrl, fileName });
});

export const config = { path: '/api/upload-url' };
