// "You have a new booking" alerts to the detailer (and Gleam's own copy).
// Sent when a booking is made, or, when the customer pays through Gleam, once their card is saved.
import { detailerContact } from './wix.mjs';
import { sendEmail, sendText, quietly, adminEmail, adminPhone } from './notify.mjs';
import { FEE_RATE } from './stripe.mjs';

const money = v => '$' + (Math.round(v * 100) % 100 ? v.toFixed(2) : Math.round(v));

export async function bookingAlerts(ctx, v, d) {
  const total = Number(v.total) || 0;
  const who = String(d.name || 'your detailer');
  const what = String(v.package || 'Detail') + (v.addons ? ' + ' + String(v.addons).split(' · ').map(a => a.replace(/\s\$[\d.]+$/, '')).join(', ') : '');
  const place = v.serviceType === 'shop' ? String(v.shopAddress || '') : String(v.address || '') + (v.zip ? ' ' + v.zip : '');
  const where = v.serviceType === 'shop' ? 'Your shop, ' + place + ' (the customer brings the car)' : place + ' (you go to the customer)';
  const map = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);
  const when = v.preferredTime || 'Flexible, ask the customer';
  const paid = v.paymentStatus === 'card_saved';
  const pay = paid
    ? 'Payment: card saved through Gleam. It\'s charged when you tap Mark done. You get ' + money(total * (1 - FEE_RATE)) + ' plus any tip.'
    : 'Payment: the customer pays you directly when the job is done.';
  const lines = ['You have a new booking on Gleam', '',
    'Who: ' + v.customerName + ' · ' + v.phone + (v.email ? ' · ' + v.email : ''),
    'When: ' + when,
    'Where: ' + where, 'Map: ' + map,
    'Job: ' + what + ' · ' + money(total), v.discount > 0 ? 'Your promotion: ' + v.promoLabel + ' (saved them ' + money(v.discount) + ')' : '', pay, v.notes ? 'Notes: ' + v.notes : '', '',
    'Call or text ' + String(v.customerName).split(/\s+/)[0] + ' to agree on the time, then tap Confirm on your Gleam dashboard: allgleam.netlify.app/dashboard.html'].filter((l, i, a) => l !== '' || a[i - 1] !== '');
  const sms = 'Gleam: New booking!\nWho: ' + v.customerName + ', ' + v.phone + '\nWhen: ' + when + '\nWhere: ' + where + '\n' + map +
    '\nJob: ' + what + ' ' + money(total) + (v.discount > 0 ? ' after your promo' : '') + (paid ? ' (card on file)' : '') + '\nConfirm or decline: allgleam.netlify.app/dashboard.html';
  const c = await detailerContact(d);
  await quietly(ctx, [
    sendEmail(c.email, 'New booking: ' + v.customerName + ', ' + (v.preferredTime || 'flexible time'), lines),
    sendText(c.phone, sms),
    sendEmail(adminEmail(), '[Gleam] ' + v.customerName + ' booked ' + who, ['FYI: ' + who + ' confirms this from their dashboard. Nothing to do unless they ask for help.', '', 'Detailer: ' + who, ...lines]),
    sendText(adminPhone(), 'Gleam: ' + v.customerName + ' booked ' + who + ' (' + what + ', ' + when + ', ' + place + ').'),
  ]);
}
