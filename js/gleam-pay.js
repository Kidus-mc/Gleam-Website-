// Stripe's card form, loaded only when a payment step is shown. Card numbers go straight from
// Stripe's secure fields to Stripe; Gleam's pages and servers never see them.
let loading = null;
function stripeJs() {
  if (window.Stripe) return Promise.resolve();
  if (!loading) loading = new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://js.stripe.com/v3/'; s.async = true;
    s.onload = ok; s.onerror = () => { loading = null; no(new Error('stripe_js')); };
    document.head.appendChild(s);
  });
  return loading;
}

function look() {
  const css = getComputedStyle(document.documentElement), v = n => css.getPropertyValue(n).trim();
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  return {
    theme: light ? 'stripe' : 'night',
    variables: {
      colorPrimary: v('--accent') || '#ff3b1d', colorBackground: v('--surface') || (light ? '#ffffff' : '#141416'),
      colorText: v('--foreground') || (light ? '#111' : '#f4f4f5'), colorDanger: v('--accent-2') || '#ff5a5a',
      fontFamily: 'Onest, system-ui, sans-serif', borderRadius: '12px', spacingUnit: '4px',
    },
  };
}

/** Puts a card form (with Apple Pay / Google Pay where available) into `el`, to save a card for later. */
export async function mountCard(el, publishableKey, clientSecret) {
  await stripeJs();
  const stripe = window.Stripe(publishableKey);
  const elements = stripe.elements({ clientSecret, appearance: look() });
  const card = elements.create('payment', { layout: 'tabs', wallets: { applePay: 'auto', googlePay: 'auto' } });
  card.mount(el);
  await new Promise(r => { card.on('ready', r); setTimeout(r, 4000); });
  return {
    /** Saves the card. Resolves to an error message, or '' when saved. */
    async save() {
      const { error } = await stripe.confirmSetup({ elements, redirect: 'if_required' });
      return error ? (error.message || 'Your card couldn’t be saved. Try another card.') : '';
    },
  };
}

/** Finishes a payment that needs the bank's extra check (3-D Secure). Resolves to an error message, or ''. */
export async function finishPayment(publishableKey, clientSecret) {
  await stripeJs();
  const { error } = await window.Stripe(publishableKey).handleNextAction({ clientSecret });
  return error ? (error.message || 'Your bank didn’t approve the payment.') : '';
}
