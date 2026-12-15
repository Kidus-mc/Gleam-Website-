/* Gleam micro-interactions. Styles in assets/motion.css. Exposes window.GM for page scripts:
     GM.busy(btn, 'Sending…')   spinner in the button          GM.done(btn, 'Sent')  check mark, resolves after a beat
     GM.idle(btn)               back to normal                 GM.shake(el)          shake (wrong password, missing field)
     GM.pop(el)                 pop (saving a detailer)        GM.slide(btn, label)  turn a button into slide-to-confirm
     GM.unslide(btn)            back to a normal button        GM.grow(panel, rect)  panel grows out of the tapped card
   Wired automatically: [data-copy] buttons, [data-hold] buttons, input.gm-switch, #gmPlus menu. */
(function(){
  'use strict';
  var mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var calm = function(){ return mq.matches; };
  var esc = function(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); };
  var CHECK = '<svg class="gm-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  var buzz = function(ms){ try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} };
  var restart = function(el, cls, ms){ el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); setTimeout(function(){ el.classList.remove(cls); }, ms); };

  /* 4. Pay, spin, check */
  function busy(btn, label){
    if (!btn) return; unslide(btn);
    btn.classList.remove('gm-ok', 'gm-need'); btn.classList.add('gm-busy');
    btn.setAttribute('aria-busy', 'true'); btn.disabled = true;
    btn.innerHTML = '<span class="gm-spin" aria-hidden="true"></span><span>' + esc(label) + '</span>';
  }
  function done(btn, label, ms){
    if (!btn) return Promise.resolve();
    btn.classList.remove('gm-busy'); btn.classList.add('gm-ok'); btn.removeAttribute('aria-busy');
    btn.innerHTML = CHECK + '<span>' + esc(label || 'Done') + '</span>';
    buzz(12);
    return new Promise(function(r){ setTimeout(r, calm() ? 200 : (ms || 700)); });
  }
  function idle(btn){ if (btn) { btn.classList.remove('gm-busy', 'gm-ok'); btn.removeAttribute('aria-busy'); } }

  /* 5. Shake, 1. Pop */
  function shake(el){ if (!el) return; buzz([20, 40, 20]); if (!calm()) restart(el, 'gm-shake', 460); }
  function pop(el){ if (!el) return; buzz(10); if (!calm()) restart(el, 'gm-pop', 600); }

  /* 2. Copy -> Copied */
  document.addEventListener('click', function(e){
    var b = e.target.closest && e.target.closest('[data-copy]'); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    var text = b.getAttribute('data-copy'), label = b.getAttribute('data-copy-label') || 'Copy';
    var ok = function(){
      b.classList.add('done'); b.innerHTML = CHECK.replace('gm-check', '') + '<span>Copied</span>'; b.setAttribute('aria-label', 'Copied'); buzz(10);
      clearTimeout(b._t); b._t = setTimeout(function(){ b.classList.remove('done'); b.innerHTML = copyInner(label); b.setAttribute('aria-label', label + ': ' + text); }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, function(){ fallback(text) && ok(); });
    else if (fallback(text)) ok();
  }, true);
  function fallback(text){
    try { var t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0;top:0'; document.body.appendChild(t); t.select(); var r = document.execCommand('copy'); t.remove(); return r; } catch (e) { return false; }
  }
  function copyInner(label){ return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg><span>' + esc(label) + '</span>'; }
  /** Markup for a copy button (pages use this when they build rows). */
  function copyBtn(text, label){ label = label || 'Copy'; return '<button type="button" class="gm-copy" data-copy="' + esc(text) + '" data-copy-label="' + esc(label) + '" aria-label="' + esc(label + ': ' + text) + '">' + copyInner(label) + '</button>'; }

  /* 7. Hold to send: [data-hold="Question for screen readers"] buttons only act after a ~0.9s press. */
  var HOLD_MS = 900, holding = null;
  function tip(el, text){
    var r = el.getBoundingClientRect(), t = document.createElement('div');
    t.className = 'gm-tip'; t.textContent = text; t.style.left = (r.left + r.width / 2) + 'px'; t.style.top = (r.top - 8) + 'px';
    document.body.appendChild(t); setTimeout(function(){ t.remove(); }, 1400);
  }
  function startHold(b){
    if (holding || b.disabled) return;
    holding = b; b.style.setProperty('--hold-ms', HOLD_MS + 'ms'); b.classList.add('holding');
    requestAnimationFrame(function(){ b.style.setProperty('--hold', '1'); });
    buzz(8);
    b._ht = setTimeout(function(){
      holding = null; b.classList.remove('holding'); b.style.setProperty('--hold', '0'); buzz(25);
      b._go = true; b.click(); b._go = false;
    }, HOLD_MS);
  }
  function stopHold(b, early){
    if (!b || holding !== b) return;
    clearTimeout(b._ht); holding = null; b.classList.remove('holding'); b.style.setProperty('--hold', '0');
    if (early) { tip(b, 'Hold to ' + b.textContent.trim().toLowerCase()); if (!calm()) restart(b, 'gm-hint', 400); }
  }
  document.addEventListener('pointerdown', function(e){ var b = e.target.closest && e.target.closest('[data-hold]'); if (b && e.button === 0) { b._down = Date.now(); startHold(b); } });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function(ev){
    document.addEventListener(ev, function(e){ if (holding && (ev !== 'pointerleave' || e.target === holding)) stopHold(holding, ev === 'pointerup'); }, true);
  });
  document.addEventListener('contextmenu', function(e){ if (e.target.closest && e.target.closest('[data-hold]')) e.preventDefault(); }, true);
  document.addEventListener('keydown', function(e){
    var b = e.target.closest && e.target.closest('[data-hold]'); if (!b || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); if (!e.repeat) startHold(b);
  }, true);
  document.addEventListener('keyup', function(e){
    var b = e.target.closest && e.target.closest('[data-hold]'); if (!b || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); stopHold(b, true);
  }, true);

  /* 8. Slide to confirm */
  function slide(btn, label){
    if (!btn) return;
    btn.classList.remove('gm-busy', 'gm-ok', 'gm-need'); btn.classList.add('gm-slide'); btn.disabled = false;
    btn.setAttribute('aria-label', label.replace(/^Slide to /i, '') + ' (slide, or press Enter)');
    btn.innerHTML = '<span class="gm-fill" aria-hidden="true"></span><span class="gm-slabel">' + esc(label) + '</span><span class="gm-thumb" aria-hidden="true">' + ARROW + '</span>';
    btn.style.setProperty('--x', '0px'); btn.style.setProperty('--p', '0');
  }
  function unslide(btn){ if (btn && btn.classList.contains('gm-slide')) { btn.classList.remove('gm-slide', 'dragging', 'nudge'); btn.removeAttribute('aria-label'); btn.style.removeProperty('--x'); btn.style.removeProperty('--p'); } }
  var drag = null;
  document.addEventListener('pointerdown', function(e){
    var b = e.target.closest && e.target.closest('.gm-slide'); if (!b || b.disabled || e.button !== 0) return;
    var th = b.querySelector('.gm-thumb'), tr = th.getBoundingClientRect(), br = b.getBoundingClientRect();
    if (e.clientX > tr.right + 24) return;   // must grab the knob (or just next to it)
    drag = { b: b, x0: e.clientX, max: br.width - tr.width - 2 * (tr.left - br.left), moved: false };
    b.classList.add('dragging'); try { b.setPointerCapture(e.pointerId); } catch (x) {}
  });
  document.addEventListener('pointermove', function(e){
    if (!drag) return;
    var dx = Math.max(0, Math.min(drag.max, e.clientX - drag.x0)); if (dx > 4) drag.moved = true;
    drag.b.style.setProperty('--x', dx + 'px'); drag.b.style.setProperty('--p', (dx / drag.max).toFixed(3));
  });
  function endDrag(e){
    if (!drag) return; var d = drag; drag = null; d.b.classList.remove('dragging');
    var p = parseFloat(d.b.style.getPropertyValue('--p')) || 0;
    if (p > 0.82) {
      d.b.style.setProperty('--x', d.max + 'px'); d.b.style.setProperty('--p', '1'); buzz(25);
      setTimeout(function(){ d.b._go = true; d.b.click(); d.b._go = false; }, calm() ? 0 : 160);
    } else { d.b.style.setProperty('--x', '0px'); d.b.style.setProperty('--p', '0'); }
    d.b._dragged = d.moved;
  }
  document.addEventListener('pointerup', endDrag); document.addEventListener('pointercancel', endDrag);

  /* Clicks on hold and slide buttons only go through when the gesture finished (or from a keyboard/screen reader). */
  document.addEventListener('click', function(e){
    var b = e.target.closest && e.target.closest('[data-hold],.gm-slide'); if (!b || b._go) return;
    var keyboard = e.detail === 0;
    if (b.matches('.gm-slide')) {
      if (keyboard) return;   // Enter / screen readers: allowed
      e.preventDefault(); e.stopImmediatePropagation();
      if (!b._dragged && !calm()) restart(b, 'nudge', 720);
      b._dragged = false; return;
    }
    // hold buttons: a screen reader can't hold, so it gets a plain yes/no question instead
    if (keyboard && !b._keyHeld) { e.preventDefault(); e.stopImmediatePropagation(); if (window.confirm(b.getAttribute('data-hold') || 'Are you sure?')) { b._go = true; b.click(); b._go = false; } return; }
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);

  /* 10. Card grows: the panel starts at the card that was tapped and grows into place. */
  function grow(panel, from){
    if (!panel || !from || calm() || !panel.animate || !from.width) return;
    var to = panel.getBoundingClientRect(); if (!to.width) return;
    var sx = from.width / to.width, sy = from.height / to.height;
    var dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
    panel.style.transition = 'none';
    var a = panel.animate([
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')', borderRadius: '18px', opacity: 0.6 },
      { transform: 'none', opacity: 1 }
    ], { duration: 560, easing: 'cubic-bezier(0.2,1.15,0.35,1)' });
    var kids = panel.children; for (var i = 0; i < kids.length; i++) kids[i].animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 560, easing: 'ease-out' });
    a.onfinish = a.oncancel = function(){ panel.style.transition = ''; };
  }

  /* 9. Plus menu */
  function wirePlus(){
    var p = document.getElementById('gmPlus'); if (!p) return;
    var btn = p.querySelector('.gm-plus-btn'), first = p.querySelector('.gm-plus-menu a,.gm-plus-menu button');
    var set = function(on){ if (on) p.setAttribute('data-open', ''); else p.removeAttribute('data-open'); btn.setAttribute('aria-expanded', String(on)); btn.setAttribute('aria-label', on ? 'Close quick menu' : 'Quick menu'); };
    btn.addEventListener('click', function(){ var on = !p.hasAttribute('data-open'); set(on); buzz(8); if (on && first) setTimeout(function(){ first.focus({ preventScroll: true }); }, 60); });
    p.querySelector('.gm-plus-scrim').addEventListener('click', function(){ set(false); });
    p.querySelector('.gm-plus-menu').addEventListener('click', function(e){ if (e.target.closest('a,button')) set(false); });
    document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && p.hasAttribute('data-open')) { set(false); btn.focus(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wirePlus); else wirePlus();

  window.GM = { busy: busy, done: done, idle: idle, shake: shake, pop: pop, slide: slide, unslide: unslide, grow: grow, copyBtn: copyBtn };
})();
