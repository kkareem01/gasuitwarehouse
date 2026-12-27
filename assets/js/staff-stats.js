/* Free tie funnel on the Stats page. */

(function () {
  const { $r, esc, api, fmtDate } = window.GASWUI;
  const ONGOING_YEAR = 2090; // the default offer has a far-off end date

  const n = (v) => Number(v || 0).toLocaleString('en-US');
  const pct = (v) => (v == null ? '—' : `${v}%`);

  function funnelHtml(w) {
    const ongoing = Number(w.weekEnd.slice(0, 4)) >= ONGOING_YEAR;
    const figures = [
      ['Signed up', n(w.leads.total)],
      ['Qualified', n(w.leads.qualified)],
      ['Not qualified', n(w.leads.disqualified)],
      ['Booked', n(w.codes.issued + w.codes.redeemed + w.codes.noshow)],
      ['Redeemed', n(w.codes.redeemed)],
      ['No-show', n(w.codes.noshow)],
      ['Expired', n(w.codes.expired)],
      ['Qualified who booked', pct(w.conversion.qualifiedToBooked)],
      ['Booked who came in', pct(w.conversion.bookedToRedeemed)],
      ['Qualified who redeemed', pct(w.conversion.qualifiedToRedeemed)],
    ];
    return `<div class="funnel">
      <div class="funnel__head"><h3>${esc(w.offerName)}</h3>
        <span class="muted">${ongoing ? 'Ongoing' : `${fmtDate(w.weekStart)} to ${fmtDate(w.weekEnd)}`} · ${n(w.capUsed)} of ${n(w.cap)} claimed</span></div>
      <dl class="figures">${figures.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    </div>`;
  }

  async function load() {
    const host = $r('funnels');
    try {
      const { weeks } = await api('/api/admin/funnel-stats?weeks=12');
      host.innerHTML = weeks.length ? weeks.map(funnelHtml).join('') : '<p class="muted">No offers have run yet.</p>';
    } catch (e) {
      host.innerHTML = `<p class="muted">Could not load: ${esc(e.message)}</p>`;
    }
  }

  load();
})();
