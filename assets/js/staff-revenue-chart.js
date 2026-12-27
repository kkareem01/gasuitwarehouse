/* Sales vs ad spend, one pair of columns per month. Tap, hover or tab to a
   month for exact figures; the table below the chart holds the same numbers. */

(function () {
  const UI = window.GASWUI;
  const { esc, money } = UI;
  const HEIGHT = 260;
  const PAD = { top: 16, right: 4, bottom: 30, left: 56 };
  const TICKS = 4;

  /* Smallest round step (1, 2, 2.5 or 5 × 10ⁿ) that covers the largest value. */
  function niceMax(value) {
    const rough = Math.max(value, 100) / TICKS;
    const pow = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough);
    return step * TICKS;
  }

  const dollars = (v) => (v >= 10000 ? `$${+(v / 1000).toFixed(1)}K` : `$${v.toLocaleString('en-US')}`);

  function column(x, y, w, base, color) {
    const h = base - y;
    if (h <= 0) return '';
    const r = Math.min(4, h, w / 2);
    return `<path fill="${color}" d="M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z"/>`;
  }

  function draw(host, months) {
    const width = Math.max(300, host.clientWidth);
    const base = HEIGHT - PAD.bottom;
    const max = niceMax(Math.max(...months.flatMap((m) => [m.revenueCents || 0, m.spendCents || 0])) / 100);
    const y = (v) => base - (v / max) * (base - PAD.top);
    const band = (width - PAD.left - PAD.right) / months.length;
    const barW = Math.min(24, Math.max(5, band * 0.32));
    const everyLabel = band < 40 ? 2 : 1;

    const grid = Array.from({ length: TICKS + 1 }, (_, i) => (max / TICKS) * i).map((v) => `
      <line x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" stroke-width="1"/>
      <text x="${PAD.left - 10}" y="${y(v) + 4}" text-anchor="end">${dollars(v)}</text>`).join('');

    const marks = months.map((m, i) => {
      const x = PAD.left + band * i;
      const mid = x + band / 2;
      const spoken = `${m.label}: sales ${money(m.revenueCents || 0)}, ad spend ${m.spendCents == null ? 'not entered' : money(m.spendCents)}`;
      // Count back from the newest month so it always keeps its label.
      const showLabel = (months.length - 1 - i) % everyLabel === 0;
      return `
        ${column(mid - barW - 1, y((m.revenueCents || 0) / 100), barW, base, 'var(--chart-revenue)')}
        ${column(mid + 1, y((m.spendCents || 0) / 100), barW, base, 'var(--chart-spend)')}
        ${showLabel ? `<text x="${mid}" y="${HEIGHT - 8}" text-anchor="middle">${esc(m.short)}</text>` : ''}
        <rect class="band" data-i="${i}" x="${x}" y="${PAD.top}" width="${band}" height="${base - PAD.top}" rx="6" tabindex="0" role="img" aria-label="${esc(spoken)}"/>`;
    }).join('');

    host.innerHTML = `<svg viewBox="0 0 ${width} ${HEIGHT}" role="group" aria-label="Sales and ad spend by month">${grid}${marks}</svg><div class="chart__tip" hidden></div>`;
    const tip = host.querySelector('.chart__tip');

    const show = (rect) => {
      host.querySelectorAll('.band').forEach((b) => b.classList.toggle('is-on', b === rect));
      tip.hidden = !rect;
      if (!rect) return;
      const m = months[Number(rect.dataset.i)];
      tip.innerHTML = `<b>${esc(m.label)}</b>Sales ${money(m.revenueCents || 0)}<br>Ad spend ${m.spendCents == null ? 'not entered' : money(m.spendCents)}<br>${m.customers} bought`;
      const mid = PAD.left + band * (Number(rect.dataset.i) + 0.5);
      tip.style.left = `${Math.min(Math.max(0, mid - tip.offsetWidth / 2), width - tip.offsetWidth)}px`;
    };
    host.onpointerover = (e) => show(e.target.closest('.band'));
    host.onpointerleave = (e) => e.pointerType === 'mouse' && show(null);
    host.onclick = (e) => show(e.target.closest('.band'));
    host.onfocusin = (e) => show(e.target.closest('.band'));
    host.onfocusout = () => show(null);
  }

  /** @param {Array} months oldest first, with label and short */
  function render(host, months) {
    const empty = !months.some((m) => m.revenueCents || m.spendCents);
    document.querySelector('.legend').hidden = empty;
    if (empty) {
      host.innerHTML = '<p class="quiet-line">Recorded sales and ad spend will appear here.</p>';
      return;
    }
    draw(host, months);
    let last = host.clientWidth;
    host.resizer?.disconnect();
    host.resizer = new ResizeObserver(() => {
      if (host.clientWidth === last) return;
      last = host.clientWidth;
      // Redrawing inside the observer callback resizes what it watches.
      requestAnimationFrame(() => draw(host, months));
    });
    host.resizer.observe(host);
  }

  window.GASWRevenueChart = { render };
})();
