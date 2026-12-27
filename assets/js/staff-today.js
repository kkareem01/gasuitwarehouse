/* Today tab and the switching between tabs on /staff/intakes. */

(function () {
  const UI = window.GASWUI;
  const { $r, api, toast } = UI;
  const R = window.GASWRecords;
  const VIEWS = ['today', 'intakes', 'special-orders', 'appointments'];
  const LAST_VIEW_KEY = 'gasw.staff.activeTab';
  const REFRESH_MS = 60000;
  const LIST_LIMIT = 50; // most the server sends per list (lib/staff-crm-store.mjs)

  const panel = document.querySelector('[data-panel="today"]');
  let records = new Map(); // id -> { type, record }
  let loaded = false;
  let requestId = 0;

  const countText = (n) => (n >= LIST_LIMIT ? `${LIST_LIMIT}+` : String(n));

  /* The day at a glance: a count for each section, and a tap goes there. */
  function glanceHtml(lists) {
    const overdue = lists.due.some(([, r]) => UI.daysUntil(r.needByDate) < 0);
    const cards = [
      ['today', 'Appointments today', 'blue'],
      ['notify', 'Ready to notify', 'green'],
      ['due', 'Due soon or overdue', overdue ? 'red' : 'amber'],
      ['outcome', 'Did they come in?', 'amber'],
    ];
    return `<div class="glance">${cards.map(([id, label, tone]) => {
      const n = lists[id].length;
      return `<button type="button" class="glance__card" data-jump="${id}"${n ? ` data-tone="${tone}"` : ' disabled'}><b>${countText(n)}</b><span>${label}</span></button>`;
    }).join('')}</div>`;
  }

  function jumpTo(id) {
    const target = panel.querySelector(`[data-section="${id}"]`);
    const barHeight = document.querySelector('.topbar').offsetHeight;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY - barHeight - 16, behavior: calm ? 'auto' : 'smooth' });
    target.querySelector('h2').focus({ preventScroll: true });
  }

  function section(id, title, items, emptyText) {
    if (!items.length && !emptyText) return '';
    const body = items.length
      ? `<div class="list"><ul class="rows">${items.map(([type, r]) => R[type].renderRow(r, { mixed: true })).join('')}</ul></div>`
      : `<p class="quiet-line">${emptyText}</p>`;
    return `<section class="today-section" data-section="${id}"><h2 tabindex="-1">${title}${items.length ? ` <span>${countText(items.length)}</span>` : ''}</h2>${body}</section>`;
  }

  const tag = (type, list) => list.map((r) => [type, r]);
  const byNeedDate = (a, b) => (a[1].needByDate < b[1].needByDate ? -1 : 1);

  async function load({ quiet = false } = {}) {
    if (quiet && UI.isBusy()) return;
    requestId += 1;
    const mine = requestId;
    const body = $r('today-body');
    if (!loaded) body.innerHTML = '<div class="rows"><div class="skeleton"></div><div class="skeleton"></div></div>';
    try {
      const v = await api('/api/admin/today', { silent: quiet });
      // A slower, older answer must not undo what a newer one shows.
      if (mine !== requestId || (quiet && UI.isBusy())) return;
      const lists = {
        today: tag('bookings', v.appointmentsToday),
        outcome: tag('bookings', v.needsOutcome),
        notify: [...tag('intakes', v.intakesToNotify), ...tag('orders', v.ordersToNotify)],
        due: [...tag('intakes', v.intakesDue), ...tag('orders', v.ordersDue)].sort(byNeedDate),
        tomorrow: tag('bookings', v.appointmentsTomorrow),
      };
      records = new Map(Object.values(lists).flat().map(([type, record]) => [record.id, { type, record }]));
      $r('today-date').textContent = UI.fmtDate(v.today);
      body.innerHTML = glanceHtml(lists) + section('today', 'Appointments today', lists.today, 'No appointments today.')
        + section('notify', 'Ready, customer not told yet', lists.notify)
        + section('due', 'Due soon or overdue', lists.due, 'Nothing is due in the next 3 days.')
        + section('outcome', 'Past appointments: did they come in?', lists.outcome)
        + section('tomorrow', 'Appointments tomorrow', lists.tomorrow, 'No appointments tomorrow.');
      loaded = true;
    } catch (e) {
      if (mine !== requestId || quiet) return;
      if (loaded) toast(e.message, { error: true });
      else body.innerHTML = `<div class="empty"><b>Could not load</b>${UI.esc(e.message)}<br><button type="button" class="btn" data-refresh>Try again</button></div>`;
    }
  }

  panel.addEventListener('click', (e) => {
    if (e.target.closest('[data-refresh]')) { load(); return; }
    const jump = e.target.closest('[data-jump]');
    if (jump) { jumpTo(jump.dataset.jump); return; }
    const el = e.target.closest('[data-edit], [data-notify], [data-sale]');
    if (!el) return;
    const found = records.get(el.dataset.edit || el.dataset.notify || el.dataset.sale);
    if (!found) return;
    if (el.dataset.edit) R[found.type].openEdit(found.record);
    else if (el.dataset.notify) R[found.type].notify(found.record, Boolean(el.dataset.again));
    else R[found.type].openSale(found.record);
  });
  panel.addEventListener('change', async (e) => {
    const select = e.target.closest('[data-status-for]');
    if (!select) return;
    const { type, record } = records.get(select.dataset.statusFor);
    const next = select.value;
    const ok = await window.GASWList.saveFromSelect(select, R[type].statusOf(record), () => R[type].changeStatus(record, next));
    if (ok) R[type].afterStatus?.(record, next);
  });

  // --- tabs ----------------------------------------------------------------

  function lastView() {
    try { return localStorage.getItem(LAST_VIEW_KEY); } catch (_) { return null; }
  }

  function show(view) {
    document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== view; });
    UI.setActiveTab(view);
    try { localStorage.setItem(LAST_VIEW_KEY, view); } catch (_) { /* private mode */ }
    window.scrollTo(0, 0);
    if (view === 'today') load({ quiet: loaded });
    else document.dispatchEvent(new CustomEvent('gasw:view', { detail: view }));
  }

  /* #today, #appointments, or #open=IN-1234 (from the customer panel on
     another page). */
  function route() {
    const hash = window.location.hash.slice(1);
    const open = hash.match(/^open=([A-Z]{2}-[A-F0-9]+)$/i);
    const view = VIEWS.includes(hash) ? hash : lastView();
    show(VIEWS.includes(view) ? view : 'today');
    if (open) {
      window.history.replaceState(null, '', window.location.pathname);
      window.GASWCustomers.openRecordById(open[1]);
    }
  }

  const visible = () => !panel.hidden && !document.hidden && loaded;
  setInterval(() => visible() && load({ quiet: true }), REFRESH_MS);
  ['visibilitychange', 'gasw:online'].forEach((name) => document.addEventListener(name, () => visible() && load({ quiet: true })));
  document.addEventListener('gasw:changed', () => !panel.hidden && load());
  window.addEventListener('hashchange', route);
  // Loaded last, once every tab and the customer panel are ready.
  document.addEventListener('DOMContentLoaded', route);
})();
