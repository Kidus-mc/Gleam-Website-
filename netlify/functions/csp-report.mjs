// Collects Content-Security-Policy reports: anything the policy blocked shows up in Netlify's function log.
// Logs only which rule was hit and what was blocked (no cookies, no personal data).
export default async req => {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  const t = (await req.text()).slice(0, 4000);
  try {
    const j = JSON.parse(t);
    for (const r of Array.isArray(j) ? j : [j]) {
      const b = r['csp-report'] || r.body || r;
      console.log('CSP', b['effective-directive'] || b.effectiveDirective || b['violated-directive'], '|',
        b['blocked-uri'] || b.blockedURL || '', '|', (b['document-uri'] || b.documentURL || '').replace(/\?.*$/, ''),
        '|', (b['script-sample'] || b.sample || '').slice(0, 60));
    }
  } catch { console.log('CSP unparsed', t.slice(0, 200)); }
  return new Response(null, { status: 204 });
};
export const config = { path: '/api/csp-report' };
