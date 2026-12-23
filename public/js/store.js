(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const menu = $('#menu-btn'), drawer = $('#drawer');
  menu?.addEventListener('click', () => menu.setAttribute('aria-expanded', drawer.classList.toggle('open')));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer?.classList.contains('open')) { drawer.classList.remove('open'); menu.setAttribute('aria-expanded', false); menu.focus(); } });

  document.querySelectorAll('[data-auto]').forEach((f) => { f.addEventListener('change', () => f.requestSubmit()); $('button', f)?.setAttribute('hidden', ''); });

  $('.thumbs')?.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const main = $('#main-pic');
    main.src = b.dataset.src; main.alt = b.dataset.alt;
    for (const x of b.parentElement.children) x.setAttribute('aria-pressed', x === b);
  });

  document.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]');
    if (!c) return;
    try { await navigator.clipboard.writeText(c.dataset.copy); c.textContent = 'Copied'; } catch { /* the text is visible, so it can be copied by hand */ }
  });

  // One click, one order.
  document.querySelectorAll('form[data-once]').forEach((f) => f.addEventListener('submit', () => { const b = $('button[type=submit],button:not([type])', f); setTimeout(() => { b.disabled = true; b.textContent = 'One moment…'; }); }));
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  const wait = $('[data-refresh]');
  if (wait) setTimeout(() => location.reload(), Number(wait.dataset.refresh) * 1000);

  const gw = $('#gateway');
  if (gw) {
    const opts = JSON.parse(gw.textContent), form = $('#gateway-form'), btn = $('#pay-now'), msg = $('#pay-msg');
    const say = (t) => { msg.hidden = !t; msg.textContent = t; };
    const open = () => {
      if (!window.Razorpay) return say('The payment window could not load. Check your connection or turn off your ad blocker, then reload this page.');
      say('');
      const rz = new Razorpay({
        ...opts, theme: { color: '#0b5a66' },
        handler: (r) => { for (const k of ['razorpay_payment_id', 'razorpay_signature']) form.elements[k].value = r[k]; btn.disabled = true; btn.textContent = 'Confirming your payment…'; form.submit(); },
        modal: { ondismiss: () => say('You closed the payment window. Nothing was charged. You can try again when you are ready.') },
      });
      rz.on('payment.failed', (r) => say(`${r.error?.description || 'The payment did not go through.'} You can try again.`));
      rz.open();
    };
    btn.addEventListener('click', open);
    addEventListener('load', open);
  }
})();
