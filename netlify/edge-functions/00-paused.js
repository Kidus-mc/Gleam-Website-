// While Gleam is paused (netlify/lib/paused.mjs) every page and API call gets this answer instead.
// The "00-" keeps it ahead of the login wall. Stripe's webhook still gets through so no payment record is lost.
import { PAUSED } from '../lib/paused.mjs';

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Taking a short break | Gleam Car Detailing</title><meta name="theme-color" content="#08080a">
<link rel="icon" href="/favicon-32.png" type="image/png">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#08080a;color:#fff;font:18px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:32rem;padding:24px;text-align:center}img{width:200px;height:auto}h1{font-size:2rem;line-height:1.2;margin:24px 0 12px}p{margin:0;color:#c9c9cf}</style></head>
<body><main><img src="/assets/logo.png" alt="Gleam Car Detailing" width="240" height="106">
<h1>Gleam is taking a short break</h1><p>Bookings and logins are closed for now. Please check back soon.</p></main></body></html>`;

export default (request) => {
  if (!PAUSED) return;
  const headers = { 'Cache-Control': 'no-store', 'Retry-After': '86400' };
  if (new URL(request.url).pathname.startsWith('/api/')) {
    return Response.json({ error: 'paused', message: 'Gleam is taking a short break. Please check back soon.' }, { status: 503, headers });
  }
  return new Response(PAGE, { status: 503, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
};

export const config = {
  path: '/*',
  excludedPath: ['/assets/*', '/favicon-32.png', '/api/stripe-webhook'],
};
