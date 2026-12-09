// Tighter rate limit for the calls that SAVE something (bookings, detailer applications, photo uploads,
// payments, profile saves, problem reports): at most 30 a minute from one IP address. A real person
// sends one or two. Each of these also has its own per-account cap in the function itself
// (e.g. 5 bookings an hour), which holds even when a bot fires many at the same instant.
export default () => {};

export const config = {
  path: ['/api/book', '/api/apply', '/api/upload-url', '/api/payments', '/api/profile', '/api/report'],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
