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

Needs one Netlify environment variable: `WIX_CLIENT_SECRET` (Wix → Settings → Headless Settings → client → Generate Client Secret). Never put it in the code.

## Payments (Stripe)

Customers save a card when they book and are charged after the job; detailers get paid through Stripe Express accounts, minus Gleam's 10% (never of the tip). Everything is in `netlify/lib/stripe.mjs` and `netlify/lib/payments.mjs`, and switches on once these Netlify environment variables exist (use `sk_test_…` / `pk_test_…` keys while testing):

- `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`: Stripe Dashboard → Developers → API keys.
- `STRIPE_WEBHOOK_SECRET`: Developers → Webhooks → endpoint `https://allgleam.netlify.app/api/stripe-webhook` listening to **Your account** events: `setup_intent.succeeded`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.processing`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`.
- `STRIPE_CONNECT_WEBHOOK_SECRET`: a second endpoint at the same address listening to **Connected accounts** events: `account.updated`.

Refunds and chargebacks are handled on the owner page (`admin.html`): **Refund…** either pulls the detailer's share and Gleam's fee back, or has Gleam pay it; **Take back from detailer** recovers the detailer's share after a chargeback about their work. Chargebacks are emailed to `ADMIN_EMAIL`; answer them in the Stripe Dashboard before the due date.
