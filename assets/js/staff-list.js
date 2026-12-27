/* The behaviour every staff list shares: status buttons with counts, search
   across all statuses, "Show more", CSV export, undo, and background refresh. */

(function () {
  const UI = window.GASWUI;
  const { $r, esc, icon, api, toast } = UI;
  const PAGE_SIZE = 200;
  const REFRESH_MS = 60000;
  const LONG_TEXT = 150;

  function statusSelect({ id, status, statuses, label }) {
    const known = statuses.some((s) => s.value === status);
    // Old records can hold a retired status: show it, but only offer current ones.
    const legacy = known ? '' : `<option value="${esc(status)}" disabled selected>${esc(status.replace(/_/g, ' '))}</option>`;
    const tone = statuses.find((s) => s.value === status)?.tone || 'grey';
    return `<select class="status" data-status-for="${esc(id)}" data-tone="${tone}" aria-label="Status for ${esc(label)}">
      ${legacy}${statuses.map((s) => `<option value="${s.value}"${s.value === status ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}
    </select>`;
  }

  /* One long note should not push every other customer off the screen. */
  function clip(text, id) {
    const s = String(text || '');
    if (s.length <= LONG_TEXT) return esc(s);
    const cut = s.slice(0, LONG_TEXT);
    const atWord = cut.lastIndexOf(' ') > LONG_TEXT * 0.6 ? cut.slice(0, cut.lastIndexOf(' ')) : cut;
    return `${esc(atWord)}… <button type="button" class="link-btn read-all" data-edit="${esc(id)}">Read all</button>`;
  }

  /* Need-by date for tailoring and orders. */
  function whenHtml(ymd, { done = false } = {}) {
    if (!ymd) return '<div class="when"><span>No date set</span></div>';
    const days = UI.daysUntil(ymd);
    const tone = days < 0 ? 'overdue' : days <= 3 ? 'urgent' : '';
    return `<div class="when"><b>${UI.fmtDate(ymd)}</b>${done ? '' : `<span class="${tone}">${UI.relativeDay(days, 'overdue')}</span>`}</div>`;
  }

  /* Appointments: time first and large. `short` drops the date where the
     section heading already says which day it is. */
  function leadTimeHtml(slot, { short = false, needsOutcome = false } = {}) {
    if (!slot?.date) return '<div class="when"><span>No date set</span></div>';
    const days = UI.daysUntil(slot.date);
    const [clock, half] = UI.fmtTime(slot.time).split(' ');
    const day = short && days >= 0 ? '' : `<span class="when__day">${UI.fmtDate(slot.date)}</span>`;
    const hint = needsOutcome ? '<span class="urgent">Came in?</span>'
      : day ? `<span>${UI.relativeDay(days, 'ago')}</span>` : '';
    return `<div class="when when--lead"><b class="when__time">${esc(clock)}<small>${esc(half || '')}</small></b>${day}${hint}</div>`;
  }

  function urgencyClass(ymd, done) {
    const days = UI.daysUntil(ymd);
    if (done || days == null) return '';
    return days < 0 ? 'is-overdue' : days <= 3 ? 'is-urgent' : '';
  }

  function whoHtml({ id, name, meta, contact }) {
    return `<div class="who-contact">
      <div class="who">
        <div class="who__top"><button type="button" class="who__name" data-edit="${esc(id)}">${esc(name || 'No name')}</button>${UI.historyButton(contact, id, name)}</div>
        <div class="who__meta">${meta}</div>
      </div>
      ${UI.contactHtml(contact, name)}
    </div>`;
  }

  /* Saves a status picked in a list. If it fails, the label goes back to what
     is really stored, so the screen never claims a change that was not saved. */
  async function saveFromSelect(select, before, save) {
    select.blur();
    select.disabled = true;
    const ok = await save();
    select.disabled = false;
    if (!ok) select.value = before;
    return ok;
  }

  /* Point out the row that just changed, if it is still in the list. */
  function flash(root, id) {
    root.querySelector(`[data-status-for="${CSS.escape(id)}"]`)?.closest('.row').classList.add('is-changed');
  }

  /* Notify cell shared by tailoring and special orders. */
  function noticeHtml({ id, ready, sentAt, hasContact, label }) {
    if (sentAt) {
      return `<div class="sent"><b>✓ Notified ${esc(UI.timeAgo(sentAt))}</b>${ready ? `<button type="button" class="link-btn" data-notify="${esc(id)}" data-again="1">Send again</button>` : ''}</div>`;
    }
    if (!ready) return '<div></div>';
    if (!hasContact) return '<span class="muted">No phone or email to notify</span>';
    return `<button type="button" class="btn btn-strong" data-notify="${esc(id)}">${esc(label)}</button>`;
  }

  /* Confirm, send, and report which channels worked. Resolves true if sent. */
  async function sendNotice({ record, path, what, again }) {
    const name = UI.fullName(record) || 'this customer';
    const targets = [record.phone && `text ${record.phone}`, record.email && `email ${record.email}`].filter(Boolean).join(' and ');
    const yes = await UI.confirmDialog({
      title: again ? `Send the ${what} again?` : `Send the ${what}?`,
      message: `This will ${targets} to tell ${name} it is ready.`,
      confirm: 'Send now',
    });
    if (!yes) return false;
    toast('Sending…');
    try {
      const j = await api(path, { body: { id: record.id, force: Boolean(again) } });
      const failed = [
        record.phone && !j.sms?.ok && 'The text did not go through.',
        record.email && !j.email?.ok && 'The email did not go through.',
      ].filter(Boolean).join(' ');
      const sent = [j.sms?.ok && 'text', j.email?.ok && 'email'].filter(Boolean).join(' and ');
      toast(`Sent by ${sent}.${failed ? ` ${failed}` : ''}`, { error: Boolean(failed) });
      return true;
    } catch (e) {
      toast(e.message, { error: true });
      return false;
    }
  }

  /**
   * @param {object} cfg
   * @param {string} cfg.view       panel id, e.g. 'intakes'
   * @param {string} cfg.endpoint   list URL
   * @param {string} cfg.key        response property holding the rows
   * @param {string} cfg.headClass  optional class for the desktop heading row
   * @param {Array}  cfg.statuses   [{ value, label, tone }]
   * @param {string} cfg.firstStatus status selected on load
   * @param {string[]} cfg.columns  desktop column headings (5; last may be a pair)
   * @param {Function} cfg.renderRow, cfg.statusOf, cfg.saveStatus, cfg.onEdit, cfg.onNotify
   */
  function createList(cfg) {
    const panel = document.querySelector(`[data-panel="${cfg.view}"]`);
    let state = { status: cfg.firstStatus, search: '', limit: PAGE_SIZE, records: [], hasMore: false, loaded: false };
    let requestId = 0;
    let debounce = null;

    $r('toolbar', panel).innerHTML = `
      <div class="pills" role="group" aria-label="Filter by status">
        ${[...cfg.statuses, { value: 'all', label: 'All' }].map((s) => `<button type="button" class="pill" data-pill="${s.value}" aria-pressed="${s.value === state.status}">${esc(s.label)}<span class="pill__n" data-count="${s.value}"></span></button>`).join('')}
      </div>
      <input type="search" class="toolbar__search" placeholder="${esc(cfg.searchHint)}" aria-label="Search ${esc(cfg.noun)} by ${esc(cfg.searchHint.toLowerCase())}" enterkeyhint="search" autocomplete="off" />`;
    $r('list-actions', panel).innerHTML = `
      <button type="button" class="btn btn-icon btn-quiet" data-refresh aria-label="Refresh" title="Refresh">${icon('refresh')}</button>
      <button type="button" class="btn btn-icon btn-quiet" data-csv aria-label="Download as spreadsheet" title="Download as spreadsheet">${icon('download')}</button>`;
    const body = $r('list', panel);
    body.className = 'list';

    // Searching looks through every status, so a match is never hidden.
    const params = (extra = {}) => new URLSearchParams({
      status: state.search ? 'all' : state.status,
      ...(state.search ? { q: state.search } : {}),
      ...extra,
    });

    // A search looks through every status, so "All" is what's really showing.
    function markPill() {
      const shown = state.search ? 'all' : state.status;
      panel.querySelectorAll('[data-pill]').forEach((p) => p.setAttribute('aria-pressed', String(p.dataset.pill === shown)));
    }

    function render() {
      const { records, search, status, hasMore } = state;
      const head = `<div class="rows-head ${cfg.headClass || ''}" aria-hidden="true">${cfg.columns.map((c) => (Array.isArray(c)
        ? `<span class="rows-head--split">${c.map((x) => `<span>${esc(x)}</span>`).join('')}</span>` : `<span>${esc(c)}</span>`)).join('')}</div>`;
      const note = search ? `<p class="list-note" role="status">${records.length}${hasMore ? '+' : ''} found for “${esc(search)}” in all statuses</p>` : '';
      if (!records.length) {
        const label = cfg.statuses.find((s) => s.value === status)?.label;
        body.innerHTML = `${note}<div class="empty"><b>${search ? 'No matches' : 'Nothing here'}</b>${esc(search ? 'Check the spelling, or try the phone number.' : label ? `No ${cfg.noun} marked “${label}”.` : `No ${cfg.noun} yet.`)}</div>`;
        return;
      }
      body.innerHTML = `${note}${head}<ul class="rows">${records.map((r) => cfg.renderRow(r)).join('')}</ul>`
        + (hasMore ? '<div class="more"><button type="button" class="btn" data-more>Show more</button></div>' : '');
    }

    async function load({ quiet = false } = {}) {
      if (quiet && UI.isBusy()) return;
      requestId += 1;
      const mine = requestId;
      if (!state.loaded) body.innerHTML = '<div class="rows"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';
      try {
        const j = await api(`${cfg.endpoint}?${params({ limit: state.limit })}`, { silent: quiet });
        // A slower, older answer must not replace a newer one, nor redraw
        // under someone who started typing meanwhile.
        if (mine !== requestId || (quiet && UI.isBusy())) return;
        state = { ...state, records: j[cfg.key] || [], hasMore: Boolean(j.hasMore), loaded: true };
        render();
        Object.entries(j.counts || {}).forEach(([k, n]) => {
          const el = panel.querySelector(`[data-count="${k}"]`);
          if (el) el.textContent = n;
        });
        if (typeof j.newCount === 'number') UI.setBadge(j.newCount);
      } catch (e) {
        if (mine !== requestId || quiet) return;
        if (state.loaded) toast(e.message, { error: true });
        else body.innerHTML = `<div class="empty"><b>Could not load</b>${esc(e.message)}<br><button type="button" class="btn" data-refresh>Try again</button></div>`;
      }
    }

    async function changeStatus(record, next, { undoable = true } = {}) {
      const prev = cfg.statusOf(record);
      const label = cfg.statuses.find((s) => s.value === next)?.label;
      try {
        await cfg.saveStatus(record.id, next);
      } catch (e) {
        toast(e.message, { error: true });
        load({ quiet: true });
        return false;
      }
      const canUndo = undoable && cfg.statuses.some((s) => s.value === prev);
      toast(`${UI.fullName(record.customer || record) || 'Record'}: ${label}`, canUndo ? {
        action: 'Undo',
        onAction: () => changeStatus({ ...record, ...cfg.withStatus(next) }, prev, { undoable: false }),
      } : {});
      await load();
      flash(body, record.id);
      document.dispatchEvent(new CustomEvent('gasw:changed'));
      return true;
    }

    const find = (id) => state.records.find((r) => r.id === id);

    panel.addEventListener('click', (e) => {
      const hit = (sel) => e.target.closest(sel);
      const pill = hit('[data-pill]');
      if (pill) {
        clearTimeout(debounce);
        panel.querySelector('.toolbar__search').value = '';
        state = { ...state, status: pill.dataset.pill, search: '', limit: PAGE_SIZE };
        markPill();
        load();
      } else if (hit('[data-refresh]')) load();
      else if (hit('[data-csv]')) UI.downloadCsv(`${cfg.endpoint}?${params({ format: 'csv' })}`, cfg.csvName);
      else if (hit('[data-more]')) {
        state = { ...state, limit: state.limit + PAGE_SIZE };
        load();
      } else if (hit('[data-edit]')) cfg.onEdit(find(hit('[data-edit]').dataset.edit));
      else if (hit('[data-notify]')) {
        const btn = hit('[data-notify]');
        cfg.onNotify(find(btn.dataset.notify), Boolean(btn.dataset.again));
      } else if (hit('[data-sale]')) cfg.onSale(find(hit('[data-sale]').dataset.sale));
    });
    panel.addEventListener('change', (e) => {
      const select = e.target.closest('[data-status-for]');
      if (!select) return;
      const record = find(select.dataset.statusFor);
      const next = select.value;
      saveFromSelect(select, cfg.statusOf(record), () => changeStatus(record, next))
        .then((ok) => ok && cfg.afterStatus?.(record, next));
    });
    panel.querySelector('.toolbar__search').addEventListener('input', (e) => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        state = { ...state, search: e.target.value.trim(), limit: PAGE_SIZE };
        markPill();
        load();
      }, 250);
    });

    const visible = () => !panel.hidden && !document.hidden;
    setInterval(() => visible() && load({ quiet: true }), REFRESH_MS);
    ['visibilitychange', 'gasw:online'].forEach((name) => document.addEventListener(name, () => visible() && state.loaded && load({ quiet: true })));
    document.addEventListener('gasw:view', (e) => e.detail === cfg.view && load({ quiet: state.loaded }));

    return { load, changeStatus, statusOf: cfg.statusOf };
  }

  window.GASWList = { createList, clip, saveFromSelect, statusSelect, whenHtml, leadTimeHtml, urgencyClass, whoHtml, noticeHtml, sendNotice };
})();
