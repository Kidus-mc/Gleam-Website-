/* Detailers' own promotions. One copy of the rules, used by the booking page, the detailer
   dashboard AND the server (netlify/functions/book.mjs imports this file), so the price a
   customer sees is the price the server charges.

   A promotion: {
     id, on,                     // on = shown to customers
     kind: 'percent' | 'amount', value,   // 15 = 15% off, or $15 off
     min,                        // only when the booking is $min or more (0 = any booking)
     pk: [],                     // only these services: exterior, interior, full, addons ([] = all)
     days: [],                   // only bookings on these weekdays, 0 = Sunday ([] = any day)
     first,                      // only a customer's first booking with this detailer
     ends,                       // 'YYYY-MM-DD', last day it can be booked ('' = no end)
     note                        // the detailer's own words, e.g. "Holiday special"
   }
   Promotions don't stack: a booking gets the one that saves the customer the most. */
(function () {
  const PK = ['exterior', 'interior', 'full', 'addons'];
  const PK_NAME = { exterior: 'Exterior', interior: 'Interior', full: 'Full Detail', addons: 'Add-ons only' };
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MAX = 5;
  const r2 = x => Math.round(x * 100) / 100;
  const money = v => '$' + (Math.round(v * 100) % 100 ? v.toFixed(2) : Math.round(v));
  const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : '';
  const weekday = d => new Date(d + 'T12:00:00Z').getUTCDay();
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };

  /** Cleans promotions from a form or from storage. Anything odd is dropped or fixed, never trusted. */
  function clean(list) {
    const out = [], seen = new Set();
    for (const p of Array.isArray(list) ? list : []) {
      if (!p || typeof p !== 'object') continue;
      const kind = p.kind === 'amount' ? 'amount' : 'percent';
      const value = kind === 'percent' ? Math.round(num(p.value)) : r2(num(p.value));
      if (kind === 'percent' ? !(value >= 1 && value <= 90) : !(value >= 1 && value <= 1000)) continue;
      let id = String(p.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 12);
      if (!id || seen.has(id)) id = Math.random().toString(36).slice(2, 10);
      seen.add(id);
      out.push({
        id, on: p.on !== false, kind, value,
        min: Math.min(10000, Math.max(0, r2(num(p.min)))),
        pk: PK.filter(k => Array.isArray(p.pk) && p.pk.includes(k)),
        days: [0, 1, 2, 3, 4, 5, 6].filter(d => Array.isArray(p.days) && p.days.map(Number).includes(d)),
        first: !!p.first,
        ends: iso(p.ends),
        note: String(p.note || '').replace(/(https?:\/\/|www\.)\S*/gi, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60),
      });
      if (out.length >= MAX) break;
    }
    return out;
  }

  const niceDate = d => { const [, m, day] = d.split('-').map(Number); return MON[m - 1] + ' ' + day; };
  function dayText(days) {
    if (!days.length || days.length === 7) return '';
    const k = days.join('');
    if (k === '12345') return 'Mon–Fri';
    if (k === '06') return 'Weekends';
    // runs like Tue–Thu
    if (days.length > 2 && days.every((d, i) => !i || d === days[i - 1] + 1)) return DAY[days[0]] + '–' + DAY[days[days.length - 1]];
    return days.map(d => DAY[d]).join(', ');
  }

  /** What customers read, e.g. "Holiday special: 15% off bookings $200+ · Full Detail · Mon–Fri · Ends Dec 31". */
  function label(p, opts) {
    const o = opts || {};
    const head = (p.kind === 'percent' ? p.value + '% off' : money(p.value) + ' off') + (p.min > 0 ? ' bookings ' + money(p.min) + '+' : '');
    const bits = [
      p.pk.length && p.pk.length < PK.length ? p.pk.map(k => PK_NAME[k]).join(', ') + ' only' : '',
      dayText(p.days),
      p.first ? 'First booking only' : '',
      p.ends && !o.noEnd ? 'Ends ' + niceDate(p.ends) : '',
    ].filter(Boolean);
    return (p.note ? p.note + ': ' : '') + head + (bits.length ? ' · ' + bits.join(' · ') : '');
  }
  /** The short version for a detailer card, e.g. "15% off $200+". */
  const short = p => (p.kind === 'percent' ? p.value + '% off' : money(p.value) + ' off') + (p.pk.length === 1 ? ' ' + PK_NAME[p.pk[0]] : '') + (p.min > 0 ? ' ' + money(p.min) + '+' : '') + (p.first ? ' · 1st visit' : '');

  /** Promotions customers can still book. today = 'YYYY-MM-DD'. */
  const live = (list, today) => clean(list).filter(p => p.on && (!p.ends || p.ends >= today));

  /** Does this promotion fit this booking? b = { pkg, subtotal, date, today, firstTime } */
  function fits(p, b) {
    if (!p.on || (p.ends && p.ends < b.today)) return false;
    if (p.pk.length && !p.pk.includes(b.pkg)) return false;
    if (!(b.subtotal >= p.min) || !(b.subtotal > 0)) return false;
    if (p.days.length && !(b.date && p.days.includes(weekday(b.date)))) return false;
    if (p.first && b.firstTime === false) return false;
    return true;
  }
  const off = (p, subtotal) => r2(Math.min(subtotal, p.kind === 'percent' ? subtotal * p.value / 100 : p.value));

  /** The promotion that saves the most on this booking: { promo, off } or null. */
  function best(list, b) {
    let top = null;
    for (const p of clean(list)) {
      if (!fits(p, b)) continue;
      const o = off(p, b.subtotal);
      if (o > 0 && (!top || o > top.off)) top = { promo: p, off: o };
    }
    return top;
  }

  globalThis.GleamPromos = { PK, PK_NAME, DAY, MAX, clean, label, short, live, fits, off, best, money };
})();
