# Gleam

On-demand car detailing marketplace. Members log in, see the detailers who serve their saved ZIP (mobile detailers who come to them, or shops they drive to) with each detailer's own prices, and send a booking request. Detailers apply with their prices, service area or shop address, custom add-ons and photos of their work.

Plain static site (HTML, CSS, JS) with no build step, plus a few Netlify functions. Member login (email + password, Continue with Google) runs on Supabase Auth. Data and media live in Wix Headless and are only reached through the Netlify functions below. The Supabase publishable key and Wix client ID in the pages are public by design.

| Page | What it is |
| --- | --- |
| `index.html` | Home: packages, detailer list, booking request, saved address |
| `detailers.html` | Detailer application: mobile and/or shop, prices, area, add-ons, work photos |
| `login.html` | Log in / create account (customers and detailers) |
| `account.html` | My account: booking requests (with shop directions), application status |
| `privacy.html`, `terms.html`, `404.html` | Legal and not-found pages |

## Deploy

- **Netlify:** connect this repo, leave the build command empty, publish directory `.` (already set in `netlify.toml`).
- **Wix address:** only forwards visitors to the Netlify site; nothing is published there anymore.

## Code

- `js/gleam-auth.js`: Supabase login, sign-up, Google, password reset, logout and the login cookie (readable source, edit directly).
- `js/vendor/supabase-auth.js`: Supabase's login library (@supabase/auth-js 2.118.0, MIT), bundled so there's no build step.
- `assets/`: shared styles for the simpler pages, light mode, and the cookie-choices + Appearance menu script.

## Server (Netlify)

- `netlify/edge-functions/login-wall.js`: checks the member's login before the homepage, detailers page and account page are sent.
- `netlify/functions/book.mjs`: saves booking requests and works out the price from the detailer's listing.
- `netlify/functions/my-bookings.mjs`: returns only the logged-in member's own requests.
- `netlify/functions/profile.mjs`: the member's own saved ZIP and address.
- `netlify/functions/apply.mjs`: saves detailer applications (known fields only, Wix photo links only, 3 a day).
- `netlify/functions/my-application.mjs`: the member's latest application and whether it's live.
- `netlify/functions/upload-url.mjs`: one-time photo upload links for logged-in detailers.
- `netlify/functions/health.mjs`: says whether the server is set up.
- `netlify/lib/paused.mjs`: the switch that pauses all of Gleam (site, API, scheduled jobs, alert emails). Set `PAUSED` to `false` to bring it back.
- `netlify/functions/watchdog.mjs`: every 5 minutes checks the site, Wix and Supabase; emails ADMIN_EMAIL if one is down.
- `netlify/functions/report.mjs`: the login pages report sign-up/login failures that happen in the browser (e.g. Supabase email limits); emails ADMIN_EMAIL.
- `netlify/lib/ops.mjs`: the "something broke" emails (one per problem every 10 minutes at most, 20 a day per server). Any 5xx from a function sends one.
- `netlify/edge-functions/rate-limit-api.js` / `rate-limit-writes.js`: Netlify rate limits per IP: 200 API calls a minute, 30 saves a minute. These use both of the 2 code-based rate-limit rules the Free plan allows.

Under load: one shared Wix login per server, Wix reads retried on busy/temporary errors, new items carry a `saveKey` so a failed save can be checked and retried without duplicates, and bookings/applications are re-checked right after saving (`keptInFirst`) so two people can't get the same time and one account can't exceed its cap by sending many requests at once.

Needs one Netlify environment variable: `WIX_CLIENT_SECRET` (Wix → Settings → Headless Settings → client → Generate Client Secret). Never put it in the code.
