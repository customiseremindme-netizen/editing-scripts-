(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.add('js');

  /* Menu on small screens */
  const menu = $('#menu'), nav = $('#nav');
  const toggle = (open) => { nav.classList.toggle('open', open); menu.setAttribute('aria-expanded', open); document.body.style.overflow = open ? 'hidden' : ''; };
  menu?.addEventListener('click', () => toggle(menu.getAttribute('aria-expanded') !== 'true'));
  nav?.addEventListener('click', (e) => e.target.closest('a') && toggle(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav?.classList.contains('open')) { toggle(false); menu.focus(); } });
  matchMedia('(min-width: 1001px)').addEventListener('change', () => toggle(false));

  /* Picking a pack restacks the boxes and updates every price and button that follows it */
  const pick = $('#pick'), stack = $('#stack');
  const choose = ({ dataset: d, value }) => {
    const n = Number(d.n);
    stack.classList.remove('new');
    stack.style.setProperty('--n', n);
    stack.style.setProperty('--zoom', 1 + (Number(stack.dataset.max) - n) * 0.035);
    for (const box of $$('.box', stack)) {
      const i = JSON.parse(box.dataset.at)[d.id];
      box.classList.toggle('out', i < 0);
      box.style.transitionDelay = `${i < 0 ? 0 : 90 + i * 28}ms`;
      if (i >= 0) box.style.setProperty('--i', i);
    }
    $('#label b').textContent = d.title;
    $('#label small').textContent = d.count;
    for (const el of $$('[data-pick]')) {
      if (el.dataset.pick === 'href') el.href = `/buy/${value}`; else el.textContent = d[el.dataset.pick];
    }
  };
  if (stack && $('input[type=radio]', pick)) {
    pick.addEventListener('change', (e) => choose(e.target));
    const on = $(':checked', pick);
    if (!on.defaultChecked) choose(on); // the browser put back an earlier choice
  }
  if (stack && !calm && matchMedia('(hover: hover)').matches) {
    const scene = stack.closest('.scene');
    let frame;
    const tilt = (y, x) => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { stack.style.setProperty('--my', y); stack.style.setProperty('--mx', x); }); };
    scene.addEventListener('pointermove', (e) => { const b = scene.getBoundingClientRect(); tilt(((e.clientX - b.x) / b.width - 0.5) * 16, (0.5 - (e.clientY - b.y) / b.height) * 7); });
    scene.addEventListener('pointerleave', () => tilt(0, 0));
  }

  /* Things that arrive as you scroll, and the buy button that follows you once the first one is out of sight */
  const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target); } }, { rootMargin: '0px 0px -9% 0px' });
  $$('[data-in], .shot').forEach((el) => seen.observe(el));
  const followers = $$('#buybar, .later'), here = new Set();
  if (followers.length && pick) {
    const watch = new IntersectionObserver((list) => {
      for (const e of list) here[e.isIntersecting ? 'add' : 'delete'](e.target);
      followers.forEach((f) => { f.classList.toggle('show', !here.size); f.inert = here.size > 0; });
    });
    $$('#pick .btn.big, #last, .ftr').forEach((el) => watch.observe(el));
  }

  /* Show one kind of tool. The rest slide away where the browser can animate it. */
  $('#filter')?.addEventListener('click', (e) => {
    const chip = e.target.closest('button');
    if (!chip) return;
    const spines = $$('#spines .spine');
    const run = () => {
      for (const c of $$('button', chip.parentElement)) c.setAttribute('aria-pressed', c === chip);
      for (const s of spines) s.hidden = Boolean(chip.dataset.cat) && s.dataset.cat !== chip.dataset.cat;
    };
    if (calm || !document.startViewTransition) return run();
    spines.forEach((s, i) => { s.style.viewTransitionName = `tool-${i}`; });
    document.startViewTransition(run).finished.finally(() => spines.forEach((s) => { s.style.viewTransitionName = ''; }));
  });

  /* Smooth opening for browsers that cannot animate to an automatic height in CSS */
  if (!calm && !CSS.supports('interpolate-size', 'allow-keywords')) {
    document.addEventListener('click', (e) => {
      const summary = e.target.closest('summary');
      if (!summary) return;
      e.preventDefault();
      const box = summary.parentElement, closing = box.open && !box.dataset.closing;
      const from = box.offsetHeight;
      if (!closing) box.open = true;
      const to = closing ? summary.offsetHeight : box.scrollHeight;
      closing ? box.dataset.closing = 1 : delete box.dataset.closing;
      box.style.overflow = 'clip';
      box.getAnimations().forEach((a) => a.cancel());
      box.animate({ height: [`${from}px`, `${to}px`] }, { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' }).onfinish = () => {
        if (closing) box.open = false;
        delete box.dataset.closing;
        box.style.overflow = '';
      };
    });
  }

  $('#thumbs')?.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const main = $('#main-pic');
    main.src = b.dataset.src; main.alt = b.dataset.alt;
    for (const x of b.parentElement.children) x.setAttribute('aria-pressed', x === b);
  });

  document.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]');
    if (!c) return;
    try { await navigator.clipboard.writeText(c.dataset.copy); c.textContent = 'Copied'; } catch { /* the text is on the page, so it can be copied by hand */ }
  });

  /* Applying a coupon or switching packs reloads the checkout. What was typed stays, in this tab only. */
  const keep = $('form[data-keep]');
  if (keep) {
    const names = ['email', 'name', 'phone', 'state', 'company', 'gstin'];
    const saved = JSON.parse(sessionStorage.getItem('checkout') || '{}');
    for (const k of names) { const f = keep.elements[k]; if (f && !f.value && saved[k]) f.value = saved[k]; }
    if (keep.elements.gstin?.value || keep.elements.company?.value) keep.elements.gstin.closest('details').open = true;
    keep.addEventListener('input', () => sessionStorage.setItem('checkout', JSON.stringify({ ...saved, ...Object.fromEntries(names.filter((k) => keep.elements[k]).map((k) => [k, keep.elements[k].value])) })));
  }
  if ($('[data-done]')) sessionStorage.removeItem('checkout');

  /* One click, one order */
  $$('form[data-once]').forEach((f) => f.addEventListener('submit', () => { const b = $('button:not([type=button])', f); setTimeout(() => { b.disabled = true; b.textContent = 'One moment…'; }); }));
  addEventListener('pageshow', (e) => { if (e.persisted && $('form[data-once]')) location.reload(); });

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
        ...opts,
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
