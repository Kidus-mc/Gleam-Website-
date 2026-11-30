// A detailer's payout setup (Stripe Express account), for getting paid through Gleam.
//   GET               where their setup stands: none | pending | ready
//   POST start        create their Stripe account (once) and return Stripe's sign-up link
//   POST dashboard    a one-time link to their own Stripe Express dashboard (payouts, bank details)
// Stripe collects ID and bank details on its own pages; Gleam never sees them.
import { handle, memberFrom, sameOrigin, json, queryItems, replaceItem, ownedBy } from '../lib/wix.mjs';
import { stripe, stripeOn, SITE } from '../lib/stripe.mjs';
import { syncListings, payoutsReady as ready } from '../lib/payments.mjs';

export default handle(async req => {
  sameOrigin(req);
  const member = await memberFrom(req);
  if (!stripeOn()) return json(200, { detailer: false, off: true });
  const apps = await queryItems('DetailerApplications', { filter: ownedBy(member), sort: [{ fieldName: '_createdDate', order: 'DESC' }], paging: { limit: 20 } });
  if (!apps.length) return json(200, { detailer: false });
  const appIds = apps.map(x => x.id);
  const acctId = (apps.map(x => (x.data || {}).stripeAccountId).find(Boolean)) || '';

  if (req.method === 'GET') {
    if (!acctId) return json(200, { detailer: true, state: 'none' });
    const a = await stripe('/accounts/' + acctId, {}, { method: 'GET' });
    await syncListings(appIds, ready(a));
    return json(200, { detailer: true, state: ready(a) ? 'ready' : 'pending', submitted: !!a.details_submitted });
  }
  if (req.method !== 'POST') return json(405, { error: 'method' });
  const b = await req.json().catch(() => ({}));

  if (b.action === 'start') {
    let id = acctId;
    if (!id) {
      const a = await stripe('/accounts', {
        type: 'express', country: 'US', email: member.email || undefined, business_type: 'individual',
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        business_profile: { mcc: '7542', product_description: 'Car detailing booked through Gleam', url: SITE },
        metadata: { applicationId: appIds[0], memberId: member.id },
      }, { idem: 'acct-' + member.id });
      id = a.id;
      for (const x of apps) await replaceItem('DetailerApplications', x.id, { ...x.data, stripeAccountId: id });
    }
    const link = await stripe('/account_links', {
      account: id, type: 'account_onboarding',
      refresh_url: SITE + '/account.html?payouts=retry', return_url: SITE + '/account.html?payouts=back',
    });
    return json(200, { url: link.url });
  }

  if (b.action === 'dashboard') {
    if (!acctId) return json(409, { error: 'no_account' });
    const link = await stripe('/accounts/' + acctId + '/login_links', {});
    return json(200, { url: link.url });
  }
  return json(400, { error: 'bad_request' });
});

export const config = { path: '/api/payouts' };
