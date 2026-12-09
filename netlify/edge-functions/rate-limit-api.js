// Rate limit for ALL of Gleam's API calls: one visitor (one IP address) can make at most 200 calls a
// minute. Normal use is a handful per page, so only a bot or a broken script ever hits this; it gets
// "429 Too Many Requests" from Netlify's edge and never reaches Gleam's servers, Wix or Supabase.
// Netlify enforces this (it can take up to ~10 seconds to kick in), so this function itself does nothing.
// Stripe's webhook is left out: Stripe can legitimately send bursts from its own servers.
export default () => {};

export const config = {
  path: '/api/*',
  excludedPath: ['/api/stripe-webhook', '/api/csp-report'],
  rateLimit: { windowLimit: 200, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
