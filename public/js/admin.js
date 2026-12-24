(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const make = (tag, props) => Object.assign(document.createElement(tag), props);

  /* ---------- Menu on phones ---------- */

  const more = $('#more'), side = $('#side');
  const menu = (open) => { side.classList.toggle('open', open); more.setAttribute('aria-expanded', open); };
  more?.addEventListener('click', () => menu(!side.classList.contains('open')));
  document.addEventListener('click', (e) => { if (side?.classList.contains('open') && !side.contains(e.target) && !more.contains(e.target)) menu(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && side?.classList.contains('open')) { menu(false); more.focus(); } });

  /* ---------- Small things used on many pages ---------- */

  $('#toast button')?.addEventListener('click', () => $('#toast').remove());

  // Buttons that cannot be undone ask first. The second click comes from the box itself.
  const ask = $('#ask');
  let agreed = null;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-confirm]');
    if (!b || b === agreed || !ask) return;
    e.preventDefault();
    $('p', ask).textContent = b.dataset.confirm;
    const yes = $('.yes', ask);
    yes.textContent = b.dataset.yes || b.textContent.trim();
    yes.classList.toggle('fine', !b.classList.contains('danger'));
    yes.onclick = () => { ask.close(); agreed = b; b.click(); agreed = null; };
    ask.showModal();
  });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const text = b.dataset.copy;
    try { await navigator.clipboard.writeText(text); } catch {
      const t = make('textarea', { value: text });
      document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
    }
    const label = $('span', b) || b;
    b.dataset.was ??= label.textContent;
    label.textContent = 'Copied';
    clearTimeout(b.timer);
    b.timer = setTimeout(() => { label.textContent = b.dataset.was; }, 1800);
  });
  document.addEventListener('focusin', (e) => { if (e.target.matches('.link input')) e.target.select(); });
  for (const c of $$('[data-show]')) c.addEventListener('change', () => { c.form.elements[c.dataset.show].type = c.checked ? 'text' : 'password'; });

  // One click, one request.
  document.addEventListener('submit', (e) => {
    const b = e.submitter;
    if (b && !e.defaultPrevented && !b.name) setTimeout(() => { b.disabled = true; }, 0);
  });
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  /* ---------- Colour theme, shown before it is saved ---------- */

  for (const r of $$('.themes input')) r.addEventListener('change', () => { document.documentElement.style.cssText = r.closest('label').style.cssText; });

  /* ---------- Settings: mark the section on screen ---------- */

  const jumps = $$('.tabs.stay a');
  if (jumps.length) {
    const mark = () => {
      const end = innerHeight + scrollY >= document.body.scrollHeight - 4;
      const now = end ? jumps.at(-1) : jumps.findLast((a) => $(a.hash).getBoundingClientRect().top < 140) || jumps[0];
      for (const a of jumps) a.toggleAttribute('aria-current', a === now);
    };
    addEventListener('scroll', mark, { passive: true });
    mark();
  }

  /* ---------- Choosing files ---------- */

  const size = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
  for (const drop of $$('.drop')) {
    const input = $('input', drop), list = $(`#${input.dataset.list}`), max = Number(input.dataset.max);
    let picked = [];
    const show = () => {
      const all = new DataTransfer();
      picked.forEach((f) => all.items.add(f));
      input.files = all.files;
      $$('img', list).forEach((i) => URL.revokeObjectURL(i.src));
      list.replaceChildren(...picked.map((f, i) => {
        const li = make('li'), off = make('button', { type: 'button', className: 'btn small', textContent: 'Remove' });
        off.addEventListener('click', () => { picked.splice(i, 1); show(); });
        if (list.classList.contains('imgs')) {
          const box = make('div');
          box.append(make('span', { className: 'pill', textContent: 'New' }), off);
          li.append(make('img', { src: URL.createObjectURL(f), alt: '' }), box);
        } else {
          const name = make('span');
          name.append(make('b', { textContent: f.name }), make('small', { className: 'muted', textContent: size(f.size) }));
          li.append(name, off);
        }
        return li;
      }));
    };
    input.addEventListener('change', () => {
      const added = [...input.files], big = added.filter((f) => f.size > max * 1048576);
      picked = [...picked, ...added.filter((f) => !big.includes(f) && !picked.some((p) => p.name === f.name && p.size === f.size))];
      show();
      $('small', drop).textContent = big.length ? `${big.map((f) => f.name).join(', ')} is too large. The limit is ${max} MB for each file.` : drop.dataset.hint;
    });
    drop.dataset.hint = $('small', drop).textContent;
    for (const [on, type] of [[true, 'dragenter'], [true, 'dragover'], [false, 'dragleave'], [false, 'drop']]) drop.addEventListener(type, () => drop.classList.toggle('over', on));
  }

  /* ---------- Editing a pack or a tool ---------- */

  const form = $('#editor');
  if (form) {
    const bar = $('#savebar'), say = $('span', bar);
    let dirty = false, busy = false;
    const touch = (e) => { e.target.removeAttribute('aria-invalid'); if (busy) return; dirty = true; bar.classList.remove('bad'); say.textContent = 'You have unsaved changes'; bar.classList.add('show'); };
    form.addEventListener('input', touch);
    form.addEventListener('change', touch);
    addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

    const MB = 1048576;
    let sent = new WeakMap(), piece = MB;

    /** Sends something and gives back the JSON answer. `retry` on an error means it never properly arrived. */
    const call = (url, body, moved) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const fail = (text, more) => reject(Object.assign(new Error(text), more));
      const dropped = () => fail('The connection dropped before everything was sent. Save again to carry on from there.', { retry: true });
      xhr.open('POST', url);
      xhr.setRequestHeader('X-Save', '1');
      xhr.responseType = 'json';
      xhr.timeout = 115_000;
      if (moved) xhr.upload.onprogress = (p) => moved(p.loaded);
      xhr.onload = () => {
        const out = xhr.response;
        if (xhr.status < 400 && out && !out.error) resolve(out);
        else if (xhr.responseURL.includes('/login')) fail('You were signed out. Sign in again in another tab, then save here.');
        else if (out?.error) fail(out.error, { field: out.field, again: out.again, retry: xhr.status >= 500 });
        else dropped();
      };
      xhr.onerror = dropped;
      xhr.ontimeout = dropped;
      xhr.send(body);
    });

    // Files go first and in pieces, so a slow line or a host with a time limit cannot cut off a big one.
    // What has arrived is remembered, so saving again carries on instead of starting over.
    const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, '0')).join('');
    const upload = async (file, moved) => {
      if (!sent.has(file)) sent.set(file, { id: newId(), at: 0, done: false });
      const s = sent.get(file);
      let tries = 0;
      while (!s.done) {
        const part = file.slice(s.at, s.at + piece), began = Date.now();
        try {
          await call(`/admin/uploads/${s.id}?at=${s.at}`, part, (n) => moved(s.at + n));
          s.at += part.size;
          s.done = s.at >= file.size;
          tries = 0;
          if (Date.now() - began < 8000) piece = Math.min(piece * 2, 16 * MB);
        } catch (err) {
          tries++;
          if (!err.retry || tries > 5) throw err;
          piece = Math.max(piece / 2, MB / 4);
          await new Promise((r) => { setTimeout(r, tries * 1500); });
        }
      }
      return { id: s.id, name: file.name, size: file.size };
    };

    // Saved in the background, so big uploads show their progress and a mistake never empties the form.
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const buttons = $$('button:not([type=button])', form);
      const data = new FormData(form);
      const chosen = ['files', 'images'].map((name) => [name, data.getAll(name).filter((f) => f.name)]);
      const total = chosen.flatMap(([, list]) => list).reduce((n, f) => n + f.size, 0);
      let before = 0;
      const moved = (n) => {
        if (total < 400_000) return;
        const p = Math.min(1, (before + n) / total);
        bar.style.setProperty('--p', p);
        say.textContent = p < 1 ? `Uploading, ${Math.floor(p * 100)}%` : 'Uploaded, saving';
      };
      buttons.forEach((b) => { b.disabled = true; });
      bar.classList.remove('bad');
      bar.classList.add('show');
      say.textContent = 'Saving';
      try {
        const ready = {};
        for (const [name, list] of chosen) {
          data.delete(name);
          ready[name] = [];
          for (const f of list) { ready[name].push(await upload(f, moved)); before += f.size; }
        }
        moved(0);
        data.set('sent', JSON.stringify(ready));
        const { to } = await call(form.getAttribute('action'), data);
        dirty = false;
        location.assign(to);
      } catch (err) {
        if (err.again) sent = new WeakMap();
        busy = false;
        buttons.forEach((b) => { b.disabled = false; });
        bar.style.setProperty('--p', 0);
        bar.classList.add('show', 'bad');
        say.textContent = err.message;
        const el = err.field && form.elements[err.field];
        if (el) { el.setAttribute('aria-invalid', 'true'); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      }
    });

    // The pile of boxes follows the tools you tick.
    const pile = $('#pile'), boxes = $$('[name=tools]', form);
    const stack = () => {
      const on = boxes.filter((b) => b.checked).length;
      for (const b of boxes) $(`[data-id="${b.value}"]`, pile).classList.toggle('off', !b.checked);
      pile.classList.toggle('many', on > 12);
      $('#count').textContent = on ? `${on} ${on === 1 ? 'tool' : 'tools'}` : 'No tools yet';
    };
    if (pile) { for (const b of boxes) b.addEventListener('change', stack); stack(); }
  }

  /* ---------- Revenue chart ---------- */

  const chart = $('#chart');
  if (!chart) return;
  const data = JSON.parse($('#chart-data').textContent);
  const plot = $('.plot', chart), tip = $('.tip', chart);
  const rupees = (p) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: p % 100 ? 2 : 0 }).format(p / 100);
  const short = (p) => { const r = p / 100; return r >= 1e7 ? `₹${+(r / 1e7).toFixed(1)}Cr` : r >= 1e5 ? `₹${+(r / 1e5).toFixed(1)}L` : r >= 1e4 ? `₹${+(r / 1e3).toFixed(1)}k` : `₹${r.toLocaleString('en-IN')}`; };
  const label = (d, o) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...o });
  const niceMax = (v) => { const e = 10 ** Math.floor(Math.log10(v)); return [1, 2, 3, 4, 5, 6, 8, 10].map((m) => m * e).find((m) => m >= v); };

  const draw = () => {
    const W = plot.clientWidth, H = 230, L = 58, B = 26, T = 8, w = W - L, h = H - B - T;
    const peak = Math.max(...data.map((d) => d.revenue)), max = peak ? niceMax(peak) : 100000;
    const step = w / data.length, bar = Math.max(2, Math.min(24, step - 2));
    const y = (v) => T + h - (v / max) * h;
    let s = '';
    for (const f of [0, 0.5, 1]) s += `<line x1="${L}" x2="${W}" y1="${y(max * f)}" y2="${y(max * f)}" class="${f ? 'grid' : 'base'}"/><text x="${L - 9}" y="${y(max * f) + 5}" text-anchor="end">${short(max * f)}</text>`;
    data.forEach((d, i) => {
      const x = L + i * step + (step - bar) / 2, top = y(d.revenue), r = Math.min(4, bar / 2, (T + h - top));
      if (d.revenue) s += `<path class="bar" data-i="${i}" d="M${x},${T + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + bar - r}Q${x + bar},${top} ${x + bar},${top + r}V${T + h}Z"/>`;
    });
    const every = Math.ceil(data.length / Math.max(2, Math.floor(w / 76)));
    for (let i = data.length - 1; i >= 0; i -= every) {
      const x = L + i * step + step / 2;
      if (x < L + 20) continue;
      s += `<text x="${Math.min(x, W - 20)}" y="${H - 6}" text-anchor="middle">${label(data[i].date)}</text>`;
    }
    plot.innerHTML = `<svg width="${W}" height="${H}" aria-hidden="true">${s}</svg>${peak ? '' : '<p class="muted none">No sales in this period</p>'}`;
    const show = (e) => {
      const px = e.clientX - plot.getBoundingClientRect().left;
      const i = Math.max(0, Math.min(data.length - 1, Math.floor((px - L) / step))), d = data[i];
      $$('.bar', plot).forEach((b) => b.classList.toggle('off', b.dataset.i !== String(i)));
      tip.hidden = false;
      tip.replaceChildren(make('b', { textContent: rupees(d.revenue) }), `${label(d.date, { weekday: 'short' })}, ${d.orders} ${d.orders === 1 ? 'order' : 'orders'}`);
      const cx = L + i * step + step / 2;
      tip.style.left = `${Math.max(0, Math.min(W - tip.offsetWidth, cx - tip.offsetWidth / 2))}px`;
    };
    plot.onpointermove = show;
    plot.onpointerdown = show;
    plot.onpointerleave = () => { tip.hidden = true; $$('.off', plot).forEach((b) => b.classList.remove('off')); };
  };
  new ResizeObserver(draw).observe(plot);
})();
