/* Shared pieces of the staff portal: formatting, API calls, pop-up messages,
   dialogs, contact links and the top bar. Everything hangs off window.GASWUI. */

(function () {
  const BADGE_POLL_MS = 60000;
  const TOAST_MS = 5000;
  const TOAST_TICK_MS = 500;

  const ERROR_TEXT = {
    SLOT_TAKEN: 'That date and time is already booked. Pick another time.',
    NOT_FOUND: 'That record no longer exists. Someone may have deleted it.',
    SEND_FAILED: 'The message could not be sent.',
    ALREADY_SENT: 'A notice was already sent.',
    NOT_READY: 'Change the status first, then send the notice.',
    NO_CONTACT: 'There is no phone or email on file.',
    UNAUTHORIZED: 'You were signed out. Sign in, then try that again.',
    INVALID_AMOUNT: 'Enter a dollar amount between 0 and 50,000.',
    HAS_SALE: 'This appointment has a sale. Tap the amount and remove the sale first.',
  };

  const ICON_PATHS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    text: '<path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/>',
    download: '<path d="M12 4v11m-5-5 5 5 5-5M4 20h16"/>',
    form: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
    exit: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h10"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
  };

  // --- small helpers -------------------------------------------------------

  const $r = (name, root = document) => root.querySelector(`[data-region="${name}"]`);

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function icon(name) {
    return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
  }

  function localDate(ymd) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function todayYmd() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function daysUntil(ymd) {
    if (!ymd) return null;
    return Math.round((localDate(ymd) - localDate(todayYmd())) / 86400000);
  }

  function fmtDate(ymd) {
    if (!ymd) return '—';
    const date = localDate(ymd);
    const nearby = Math.abs(daysUntil(ymd)) < 180;
    return date.toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', ...(nearby ? {} : { year: 'numeric' }),
    });
  }

  function fmtTime(t) {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  }

  function fmtStamp(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function relativeDay(days, pastWord) {
    if (days == null) return '';
    if (days < 0) return `${-days} day${days === -1 ? '' : 's'} ${pastWord}`;
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    return `In ${days} days`;
  }

  function timeAgo(iso) {
    const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (!Number.isFinite(mins)) return '';
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    if (mins < 1440) return `${Math.floor(mins / 60)}h ago`;
    return `${Math.floor(mins / 1440)}d ago`;
  }

  /* `rounded` drops the cents, for totals where they are only noise. */
  function money(cents, { rounded = false } = {}) {
    if (cents == null) return null;
    const whole = rounded || cents % 100 === 0;
    return (cents / 100).toLocaleString('en-US', {
      style: 'currency', currency: 'USD',
      minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
    });
  }

  const fullName = (p) => `${p?.firstName || ''} ${p?.lastName || ''}`.trim();

  // --- API -------------------------------------------------------------------

  let lastReached = new Date();
  const REQUEST_TIMEOUT_MS = 25000; // forms stay locked while saving, so never wait forever

  /* A bar under the tabs while the server can't be reached, so nobody works
     from an old list without knowing it. */
  function setOnline(online) {
    const bar = $r('offline');
    if (online) {
      lastReached = new Date();
      if (bar.hidden) return;
      bar.hidden = true;
      bar.textContent = '';
      document.dispatchEvent(new CustomEvent('gasw:online'));
    } else if (bar.hidden) {
      bar.textContent = `No connection. Showing what was loaded at ${lastReached.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}. Changes won’t save until it’s back.`;
      bar.hidden = false;
    }
  }

  // AbortSignal.timeout() is missing on iPads older than iPadOS 16.
  function timeoutSignal(ms) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  /* Returns the parsed body, or throws an Error whose message staff can read. */
  async function api(path, { body, silent = false } = {}) {
    let res;
    try {
      res = await window.GASWStaff.adminFetch(path, {
        silent,
        signal: timeoutSignal(REQUEST_TIMEOUT_MS),
        ...(body ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        } : {}),
      });
    } catch (_) {
      setOnline(false);
      throw new Error('No connection. Check the Wi-Fi and try again.');
    }
    setOnline(true);
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.ok) return j;
    const detail = j.error === 'SEND_FAILED' ? (j.sms?.error || j.email?.error) : '';
    const text = ERROR_TEXT[j.error]
      || (/^[A-Z_]+$/.test(j.error || '') || !j.error ? 'Something went wrong. Try again.' : j.error);
    throw Object.assign(new Error(detail ? `${text} ${detail}` : text), { code: j.error });
  }

  async function downloadCsv(path, name) {
    try {
      const res = await window.GASWStaff.adminFetch(path);
      if (!res.ok) throw new Error('bad status');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name}-${todayYmd()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Safari on iPad reads the file after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (_) {
      toast('Could not download the file. Try again.', { error: true });
    }
  }

  // --- pop-up messages ---------------------------------------------------------

  function toast(message, { error = false, action = '', onAction = null } = {}) {
    let host = document.querySelector('.toasts');
    if (!host) {
      host = document.createElement('div');
      host.className = 'toasts';
      host.setAttribute('role', 'status');
      document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = `toast${error ? ' toast--error' : ''}`;
    el.innerHTML = `<span>${esc(message)}</span>`
      + (action ? `<button type="button" class="toast__action">${esc(action)}</button>` : '')
      + `<button type="button" aria-label="Dismiss">${icon('close')}</button>`;
    host.replaceChildren(el);
    const remove = () => el.remove();
    // Wait while a dialog covers the message, so "Undo" is still there after it.
    let left = action || error ? TOAST_MS * 1.6 : TOAST_MS;
    const timer = setInterval(() => {
      if (document.querySelector('dialog[open]')) return;
      left -= TOAST_TICK_MS;
      if (left > 0) return;
      clearInterval(timer);
      remove();
    }, TOAST_TICK_MS);
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      clearInterval(timer);
      remove();
      if (btn.classList.contains('toast__action')) onAction?.();
    });
  }

  // --- dialogs ---------------------------------------------------------------------

  /* Track the area the on-screen keyboard leaves free, so Save stays in view. */
  function trackViewport() {
    const vv = window.visualViewport;
    const root = document.documentElement.style;
    const update = () => {
      root.setProperty('--vv-height', `${vv ? vv.height : window.innerHeight}px`);
      root.setProperty('--vv-top', `${vv ? vv.offsetTop : 0}px`);
    };
    update();
    (vv || window).addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
  }

  function confirmDialog({ title, message = '', confirm = 'Continue', cancel = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'sheet sheet--confirm';
      dlg.innerHTML = `
        <form method="dialog" class="sheet__form">
          <div class="sheet__head"><h2>${esc(title)}</h2></div>
          <div class="sheet__body"><p>${esc(message)}</p></div>
          <div class="sheet__foot">
            <button class="btn btn-quiet" value="no">${esc(cancel)}</button>
            <button class="btn ${danger ? 'btn-danger-solid' : 'btn-primary'}" value="yes">${esc(confirm)}</button>
          </div>
        </form>`;
      dlg.addEventListener('close', () => {
        dlg.remove();
        resolve(dlg.returnValue === 'yes');
      });
      document.body.appendChild(dlg);
      dlg.showModal();
    });
  }

  function setFormError(form, message) {
    const box = form.querySelector('.form-error');
    box.textContent = message || '';
    box.hidden = !message;
    if (message) box.scrollIntoView({ block: 'nearest' });
  }

  /* Only the fields that differ, looking one level into objects (answers). */
  function changedFields(before, after) {
    return Object.fromEntries(Object.entries(after).flatMap(([key, value]) => {
      if (value && typeof value === 'object') {
        const inner = changedFields(before[key] || {}, value);
        return Object.keys(inner).length ? [[key, inner]] : [];
      }
      return value === before[key] ? [] : [[key, value]];
    }));
  }

  /* Wires one <dialog> form: closing, unsaved-changes check, and saving.
     `read` returns the form's values. onSave gets them all, plus just the
     ones that changed since it opened: edits send only those, so two people
     in the same record don't wipe out each other's work.
     onSave throws to keep the dialog open and show the message. */
  function formDialog(dialog, { read, onSave, onDelete }) {
    const form = dialog.querySelector('form');
    const saveBtn = form.querySelector('[type="submit"]');
    let dirty = false;
    let busy = false;
    let opened = {};

    // Closing mid-save would let the save finish on top of the next record.
    async function tryClose() {
      if (busy) return;
      if (dirty && !(await confirmDialog({
        title: 'Discard your changes?', message: 'What you typed has not been saved.',
        confirm: 'Discard', cancel: 'Keep editing', danger: true,
      }))) return;
      dialog.close();
    }

    async function run(btn, busyText, task) {
      if (busy) return;
      const label = btn.textContent;
      busy = true;
      btn.disabled = true;
      btn.textContent = busyText;
      setFormError(form, '');
      try {
        if (await task() !== false) dialog.close();
      } catch (e) {
        setFormError(form, e.message);
      } finally {
        busy = false;
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    form.addEventListener('input', () => { dirty = true; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!saveBtn.disabled) run(saveBtn, 'Saving…', () => {
        const fields = read();
        return onSave(fields, changedFields(opened, fields));
      });
    });
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); tryClose(); });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || e.target.closest('[data-close]')) tryClose();
      const del = e.target.closest('[data-delete]');
      if (del) run(del, del.dataset.busyText || 'Deleting…', onDelete);
    });
    form.querySelectorAll('input[type="tel"]').forEach((input) => {
      input.addEventListener('blur', () => { input.value = fmtPhone(input.value); });
    });

    return {
      form,
      markDirty: () => { dirty = true; },
      open() {
        dirty = false;
        opened = read();
        setFormError(form, '');
        dialog.showModal();
        // Start on the title: no keyboard popping up, no ring around Close.
        form.querySelector('h2').focus();
        form.querySelector('.sheet__body').scrollTop = 0;
      },
    };
  }

  function fmtPhone(value) {
    const digits = value.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    return digits.length === 10
      ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : value;
  }

  // --- contact links ---------------------------------------------------------------------

  /* Phones get call + text; iPads and computers get call + copy, since many
     can't place calls. */
  function contactHtml({ phone, email }, name) {
    const digits = (phone || '').replace(/\D/g, '');
    const who = esc(name || 'customer');
    if (!phone && !email) return '<div class="contact"><span class="muted">No phone or email</span></div>';
    const parts = [
      phone && `<a class="contact__phone" href="tel:+1${digits}" aria-label="Call ${who}, ${esc(phone)}">${esc(phone)}</a>`,
      phone && `<a class="contact__icon for-phone" href="sms:+1${digits}" aria-label="Text ${who}">${icon('text')}</a>`,
      phone && `<button type="button" class="contact__icon for-wide" data-copy="${esc(phone)}" aria-label="Copy phone number for ${who}" title="Copy phone number">${icon('copy')}</button>`,
      email && `<a class="contact__icon" href="mailto:${esc(email)}" aria-label="Email ${who}, ${esc(email)}" title="${esc(email)}">${icon('mail')}</a>`,
    ];
    return `<div class="contact">${parts.filter(Boolean).join('')}</div>`;
  }

  /* Opens the customer panel; records with no contact are found by their ID. */
  function historyButton({ phone, email }, id, name) {
    return `<button type="button" class="contact__icon history-btn" data-customer="${esc(phone || email || id)}" aria-label="History for ${esc(name || 'this customer')}" title="Customer history">${icon('history')}<span>History</span></button>`;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${text}`);
    } catch (_) {
      toast(`Could not copy. The number is ${text}`, { error: true });
    }
  }

  // --- top bar -------------------------------------------------------------------------------

  const TABS = [
    { id: 'today', label: 'Today', href: '/staff/intakes#today' },
    { id: 'intakes', label: 'Tailoring Intakes', href: '/staff/intakes#intakes' },
    { id: 'special-orders', label: 'Special Orders', href: '/staff/intakes#special-orders' },
    { id: 'appointments', label: 'Appointments', href: '/staff/intakes#appointments' },
    { id: 'redeem', label: 'Redeem', href: '/staff/redeem' },
    { id: 'stats', label: 'Stats', href: '/staff/stats' },
  ];
  const baseTitle = document.title;

  function renderTopbar() {
    const host = $r('topbar');
    host.className = 'topbar';
    host.innerHTML = `
      <div class="topbar__row">
        <a class="brand" href="/staff/intakes#today"><span class="wide-only">GA Suit Warehouse</span><span class="narrow-only">GASW</span></a>
        <button type="button" class="find" data-action="find-customer" aria-keyshortcuts="/">${icon('search')}<span class="wide-only">Find a customer</span><span class="narrow-only">Find customer</span></button>
        <a class="btn wide-only" href="/intake/">${icon('form')}Intake form</a>
        <a class="btn btn-icon narrow-only" href="/intake/" aria-label="Open intake form">${icon('form')}</a>
        <button type="button" class="btn btn-icon btn-quiet" data-action="sign-out" aria-label="Sign out" title="Sign out">${icon('exit')}</button>
      </div>
      <nav class="tabs" aria-label="Staff portal">
        ${TABS.map((t) => `<a class="tab" href="${t.href}" data-tab="${t.id}">${t.label}${t.id === 'appointments' ? '<span class="tab__badge" data-region="badge" hidden></span>' : ''}</a>`).join('')}
      </nav>
      <div class="offline" data-region="offline" role="status" hidden></div>`;
    if (document.body.dataset.page) setActiveTab(document.body.dataset.page);
    // The bar has no size until sign-in is checked, and changes on rotation.
    new ResizeObserver(centerActiveTab).observe(host.querySelector('.tabs'));
  }

  function setActiveTab(id) {
    document.querySelectorAll('.tab').forEach((tab) => {
      const active = tab.dataset.tab === id;
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    centerActiveTab();
  }

  function centerActiveTab() {
    const tab = document.querySelector('.tab[aria-current]');
    if (!tab) return;
    const bar = tab.parentElement;
    bar.scrollLeft = tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
  }

  function setBadge(count) {
    const badge = $r('badge');
    badge.hidden = !count;
    badge.innerHTML = `${count > 99 ? '99+' : Number(count) || 0}<span class="sr-only"> still marked Booked</span>`;
    document.title = count ? `(${count}) ${baseTitle}` : baseTitle;
  }

  async function pollBadge() {
    if (document.hidden) return;
    try {
      setBadge((await api('/api/admin/bookings-count', { silent: true })).newCount);
    } catch (_) { /* keep the last known number */ }
  }

  /* True while a refresh would get in someone's way. */
  function isBusy() {
    const el = document.activeElement;
    return Boolean(document.querySelector('dialog[open]'))
      || Boolean(el && el.closest('.page') && el.matches('input, select, textarea'));
  }

  document.addEventListener('click', (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) copyText(copy.dataset.copy);
    if (e.target.closest('[data-action="sign-out"]')) {
      confirmDialog({ title: 'Sign out on this device?', message: 'You will need the staff password to get back in.', confirm: 'Sign out' })
        .then((yes) => yes && window.GASWStaff.logout());
    }
  });

  trackViewport();
  renderTopbar();
  pollBadge();
  setInterval(pollBadge, BADGE_POLL_MS);
  document.addEventListener('visibilitychange', pollBadge);
  window.addEventListener('offline', () => setOnline(false));
  window.addEventListener('online', pollBadge);

  window.GASWUI = {
    $r, esc, icon, api, toast, confirmDialog, formDialog, downloadCsv, contactHtml, historyButton,
    todayYmd, daysUntil, fmtDate, fmtTime, fmtStamp, relativeDay, timeAgo, money, fullName,
    setActiveTab, setBadge, isBusy,
  };
})();
