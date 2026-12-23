(() => {
  const menu = document.getElementById('menu'), side = document.getElementById('side');
  menu?.addEventListener('click', () => {
    const open = side.classList.toggle('open');
    menu.setAttribute('aria-expanded', open);
  });
  document.addEventListener('click', (e) => {
    if (side?.classList.contains('open') && !side.contains(e.target) && !menu.contains(e.target)) { side.classList.remove('open'); menu.setAttribute('aria-expanded', false); }
    const ask = e.target.closest('[data-confirm]');
    if (ask && !confirm(ask.dataset.confirm)) e.preventDefault();
    const copy = e.target.closest('[data-copy]');
    if (copy) { copy.select(); navigator.clipboard?.writeText(copy.value).catch(() => {}); }
  });

  // Large uploads take a while; say so and stop a second click from sending the form twice.
  document.addEventListener('submit', (e) => {
    const b = e.submitter;
    if (!b || e.defaultPrevented || b.name) return;
    setTimeout(() => { b.disabled = true; if (e.target.enctype === 'multipart/form-data') b.textContent = 'Saving…'; }, 0);
  });
  addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

  // Warn before leaving a product with unsaved changes.
  const form = document.getElementById('product-form');
  if (form) {
    let dirty = false;
    form.addEventListener('input', () => { dirty = true; });
    form.addEventListener('submit', () => { dirty = false; });
    addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
  }

  const chart = document.getElementById('chart');
  if (!chart) return;
  const data = JSON.parse(document.getElementById('chart-data').textContent);
  const plot = chart.querySelector('.plot'), tip = chart.querySelector('.tip');
  const rupees = (p) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: p % 100 ? 2 : 0 }).format(p / 100);
  const short = (p) => { const r = p / 100; return r >= 1e7 ? `₹${+(r / 1e7).toFixed(1)}Cr` : r >= 1e5 ? `₹${+(r / 1e5).toFixed(1)}L` : r >= 1e3 ? `₹${+(r / 1e3).toFixed(1)}k` : `₹${r}`; };
  const label = (d, o) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...o });
  const niceMax = (v) => { const e = 10 ** Math.floor(Math.log10(v)); return [1, 2, 3, 4, 5, 6, 8, 10].map((m) => m * e).find((m) => m >= v); };

  const draw = () => {
    const W = plot.clientWidth, H = 230, L = 52, B = 26, T = 8, w = W - L, h = H - B - T;
    const peak = Math.max(...data.map((d) => d.revenue)), max = peak ? niceMax(peak) : 100000;
    const step = w / data.length, bar = Math.max(2, Math.min(24, step - 2));
    const y = (v) => T + h - (v / max) * h;
    let s = '';
    for (const f of [0, 0.5, 1]) s += `<line x1="${L}" x2="${W}" y1="${y(max * f)}" y2="${y(max * f)}" class="${f ? 'grid' : 'base'}"/><text x="${L - 8}" y="${y(max * f) + 4}" text-anchor="end">${short(max * f)}</text>`;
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
    plot.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-hidden="true">${s}</svg>${peak ? '' : '<p class="muted none">No sales in this period</p>'}`;
    const show = (e) => {
      const px = e.clientX - plot.getBoundingClientRect().left;
      const i = Math.max(0, Math.min(data.length - 1, Math.floor((px - L) / step))), d = data[i];
      plot.querySelectorAll('.bar').forEach((b) => b.classList.toggle('off', b.dataset.i !== String(i)));
      tip.hidden = false;
      tip.replaceChildren(Object.assign(document.createElement('b'), { textContent: rupees(d.revenue) }), `${label(d.date, { weekday: 'short' })}, ${d.orders} ${d.orders === 1 ? 'order' : 'orders'}`);
      const cx = L + i * step + step / 2;
      tip.style.left = `${Math.max(0, Math.min(W - tip.offsetWidth, cx - tip.offsetWidth / 2))}px`;
    };
    plot.onpointermove = show;
    plot.onpointerdown = show;
    plot.onpointerleave = () => { tip.hidden = true; plot.querySelectorAll('.off').forEach((b) => b.classList.remove('off')); };
  };
  new ResizeObserver(draw).observe(plot);
})();
