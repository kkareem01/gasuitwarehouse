/* Sales and ad cost on the Stats page: this month's tiles, the chart data and
   the month table. Ad spend arrives from the nightly Google Ads sync
   (lib/cron.mjs runSyncAdSpend); typing over a month pins it until "Use
   Google's figure" releases it. Averages come computed from the server
   (lib/sales-store.mjs getRevenueStats) so the math lives in one place. */

(function () {
  const UI = window.GASWUI;
  const { $r, esc, api, toast } = UI;
  const money = (cents) => UI.money(cents, { rounded: true });
  const MAX_SPEND_DOLLARS = 50000;

  const SYNC_ERRORS = {
    NOT_CONFIGURED: 'Google Ads isn’t connected on the server yet. You can still type ad spend in below.',
    REFRESH_TOKEN_REJECTED: 'Google rejected the saved login. The Ads connection needs to be authorized again.',
    TOKEN_REQUEST_FAILED: 'Could not reach Google to sign in. Try again in a minute.',
    REQUEST_FAILED: 'Could not reach Google Ads. Try again in a minute.',
  };

  const EMPTY_MONTH = {
    spendCents: null, spendSource: null, spendSyncedAt: null, bookingsCreated: 0,
    gclidBookings: 0, showed: 0, customers: 0, revenueCents: 0, aovCents: null, cacCents: null,
  };

  let adsConnected = false;

  const thisMonth = () => UI.todayYmd().slice(0, 7);
  const monthDate = (ym) => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1);
  const monthLabel = (ym) => monthDate(ym).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  function shiftMonth(ym, by) {
    const d = monthDate(ym);
    d.setMonth(d.getMonth() + by);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  const perAdDollar = (m) => (m.spendCents ? `$${(m.revenueCents / m.spendCents).toFixed(2)}` : null);
  const orDash = (v) => v ?? '—';

  /* Sales compare the same days of each month. Ad spend is only known by the
     month, so its tile compares with all of last month and says so. */
  function renderTiles(byMonth, { thisMonth: now, lastMonth: last, lastMonthThrough }) {
    const ads = byMonth.get(thisMonth()) || EMPTY_MONTH;
    const adsLast = byMonth.get(shiftMonth(thisMonth(), -1)) || EMPTY_MONTH;
    const [year, month, day] = lastMonthThrough.split('-').map(Number);
    const by = `by ${new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    const tiles = [
      ['Sales this month', money(now.revenueCents), `${money(last.revenueCents)} ${by}`],
      ['Customers who bought', now.customers, `${last.customers} ${by}`],
      ['Average sale', orDash(money(now.aovCents)), last.aovCents == null ? `No sales ${by}` : `${money(last.aovCents)} ${by}`],
      ['Ad cost per customer', orDash(money(ads.cacCents)), adsLast.cacCents == null ? 'Nothing for last month' : `${money(adsLast.cacCents)} for all of last month`],
    ];
    $r('tiles').innerHTML = tiles.map(([label, value, before]) => `
      <div class="tile"><div class="tile__label">${label}</div><div class="tile__value">${value}</div><div class="tile__sub">${before}</div></div>`).join('');
  }

  function renderSyncState(months) {
    $r('spend-help').textContent = adsConnected
      ? 'Ad spend comes from Google Ads every night. Type over a month to use your own figure instead. Sales include every booked appointment, not only customers who came from ads.'
      : 'Type in what you spent on ads each month. Sales include every booked appointment, not only customers who came from ads.';
    $r('sync-btn').hidden = !adsConnected;
    const latest = months.map((m) => m.spendSyncedAt).filter(Boolean).sort().pop();
    if (adsConnected && latest) $r('sync-status').textContent = `Last updated ${UI.timeAgo(latest)}`;
  }

  function renderChart(byMonth) {
    const oldest = [...byMonth.keys()].sort()[0] || thisMonth();
    const span = Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth(), i - 11)).filter((ym) => ym >= oldest);
    window.GASWRevenueChart.render($r('chart'), span.map((ym) => ({
      ...(byMonth.get(ym) || EMPTY_MONTH),
      label: monthLabel(ym),
      short: monthDate(ym).toLocaleDateString('en-US', { month: 'short' }),
    })));
  }

  function spendTag(m) {
    if (m.spendCents == null) return '<span class="spend-tag">Not entered yet</span>';
    if (!adsConnected) return '';
    if (m.spendSource === 'manual') {
      return `<span class="spend-tag">Typed in by hand. <button type="button" class="link-btn" data-spend-auto="${esc(m.month)}">Use Google’s figure</button></span>`;
    }
    return m.spendSyncedAt ? '' : '<span class="spend-tag">Not updated from Google yet</span>';
  }

  /* What someone typed but hasn't saved yet, by month. */
  function readDrafts() {
    const forms = [...document.querySelectorAll('.spend.is-dirty')];
    return new Map(forms.map((form) => [form.dataset.spend, form.elements.amount.value]));
  }

  function restoreDrafts(drafts) {
    document.querySelectorAll('[data-spend]').forEach((form) => {
      if (!drafts.has(form.dataset.spend)) return;
      form.elements.amount.value = drafts.get(form.dataset.spend);
      form.classList.add('is-dirty');
    });
  }

  function renderMonths(months) {
    const drafts = readDrafts();
    const cell = (label, value) => `<td data-label="${label}">${orDash(value)}</td>`;
    $r('months').innerHTML = months.map((m) => `
      <tr>
        <td class="month-name" data-label="Month">${monthLabel(m.month)}</td>
        <td class="month-spend" data-label="Ad spend">
          <form class="spend" data-spend="${esc(m.month)}" novalidate>
            <input inputmode="decimal" name="amount" maxlength="10" aria-label="Ad spend for ${monthLabel(m.month)}, in dollars" placeholder="0" value="${m.spendCents == null ? '' : (m.spendCents / 100).toFixed(2).replace(/\.00$/, '')}" />
            <button type="submit" class="btn">Save</button>
          </form>
          ${spendTag(m)}
        </td>
        ${cell('Booked', m.bookingsCreated)}
        ${cell('Booked from ads', m.gclidBookings)}
        ${cell('Came in', m.showed)}
        ${cell('Bought', m.customers)}
        ${cell('Sales', money(m.revenueCents))}
        ${cell('Average sale', money(m.aovCents))}
        ${cell('Ad cost per customer', money(m.cacCents))}
        ${cell('Sales per $1 of ads', perAdDollar(m))}
      </tr>`).join('');
    restoreDrafts(drafts);
  }

  async function load() {
    try {
      const { months, monthToDate, adsConnected: connected } = await api('/api/admin/revenue-stats?months=12');
      adsConnected = Boolean(connected);
      const byMonth = new Map(months.map((m) => [m.month, m]));
      renderTiles(byMonth, monthToDate);
      renderChart(byMonth);
      renderSyncState(months);
      // Show the current month before it has data, so spend can be typed in.
      renderMonths(byMonth.has(thisMonth()) ? months : [{ ...EMPTY_MONTH, month: thisMonth() }, ...months]);
    } catch (e) {
      $r('chart').innerHTML = `<p class="quiet-line">Could not load: ${esc(e.message)}</p>`;
    }
  }

  async function setSpend(body, btn) {
    btn.disabled = true;
    try {
      await api('/api/admin/ad-spend-set', { body });
      toast('Ad spend updated');
      // Saved, so it is no longer a draft to keep.
      btn.closest('.month-spend').querySelector('.spend').classList.remove('is-dirty');
      await load();
    } catch (e) {
      toast(SYNC_ERRORS[e.code] || e.message, { error: true });
      btn.disabled = false;
    }
  }

  async function syncNow(btn) {
    const status = $r('sync-status');
    btn.disabled = true;
    btn.textContent = 'Updating…';
    try {
      const res = await window.GASWStaff.adminFetch('/api/admin/ad-spend-sync', { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) status.textContent = SYNC_ERRORS[j.error] || 'The sync did not work. Try again.';
      else {
        const changed = (j.updated || []).length;
        const pinned = (j.skipped || []).length;
        await load();
        status.textContent = `${changed} month${changed === 1 ? '' : 's'} updated${pinned ? `, ${pinned} typed by hand left alone` : ''}`;
      }
    } catch (_) {
      status.textContent = 'No connection. Check the Wi-Fi and try again.';
    }
    btn.disabled = false;
    btn.textContent = 'Update from Google Ads';
  }

  document.addEventListener('submit', (e) => {
    const form = e.target.closest('[data-spend]');
    if (!form) return;
    e.preventDefault();
    const raw = form.elements.amount.value.replace(/[$,\s]/g, '');
    const dollars = Number(raw);
    if (raw === '' || !Number.isFinite(dollars) || dollars < 0 || dollars > MAX_SPEND_DOLLARS) {
      toast('Enter a dollar amount between 0 and 50,000.', { error: true });
      return;
    }
    setSpend({ month: form.dataset.spend, amountCents: Math.round(dollars * 100) }, form.querySelector('button'));
  });
  // Save shows up once there is something to save.
  document.addEventListener('input', (e) => e.target.closest('[data-spend]')?.classList.add('is-dirty'));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !document.querySelector('.spend.is-dirty') && !UI.isBusy()) load();
  });
  document.addEventListener('click', (e) => {
    const auto = e.target.closest('[data-spend-auto]');
    if (auto) setSpend({ month: auto.dataset.spendAuto, auto: true }, auto);
    const sync = e.target.closest('[data-region="sync-btn"]');
    if (sync) syncNow(sync);
  });

  load();
})();
