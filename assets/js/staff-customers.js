/* Customer panel: find anyone, see everything they have with the store.
   Opens beside the list on wide screens and over it on smaller ones. */

(function () {
  const UI = window.GASWUI;
  const { esc, icon, api, toast } = UI;
  const MIN_QUERY = 2;
  const wide = window.matchMedia('(min-width: 1000px)');

  const ORDER_STATUS = { pending: 'Pending', ordered: 'Ordered', arrived: 'Arrived', picked_up: 'Picked up' };
  const TAILOR_STATUS = { pending: 'Pending', sent: 'Sent to tailor', back: 'Back from tailor', picked_up: 'Picked up' };
  const APPT_STATUS = { new: 'Booked', no_show: 'No-show', showed: 'Showed', closed: 'Closed', confirmed: 'Confirmed', cancelled: 'Cancelled' };
  const APPT_TYPE = { general: 'Styling session', weddings: 'Wedding fitting', prom: 'Prom appointment', tuxedos: 'Tuxedo appointment' };

  const panel = document.createElement('aside');
  panel.className = 'panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Customers');
  panel.innerHTML = `
    <div class="panel__head"><h2>Customers</h2>
      <button type="button" class="btn btn-icon btn-quiet" data-panel-close aria-label="Close customers">${icon('close')}</button></div>
    <div class="panel__search"><input type="search" placeholder="Name, phone, email or ticket" aria-label="Find a customer" enterkeyhint="search" autocomplete="off" /></div>
    <div class="panel__body" aria-live="polite"></div>`;
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.hidden = true;
  document.body.append(scrim, panel);

  const input = panel.querySelector('input');
  const body = panel.querySelector('.panel__body');
  let records = new Map();
  let debounce = null;
  let requestId = 0;
  let opener = null;

  function historyItem(type, r) {
    records.set(r.id, { type, record: r });
    const parts = {
      intakes: () => [r.tailoringNotes, TAILOR_STATUS[r.tailorStatus], `Need by ${UI.fmtDate(r.needByDate)}${r.ticketNumber ? ` · Ticket ${r.ticketNumber}` : ''}`],
      orders: () => [[r.itemType, r.color, r.size].filter(Boolean).join(' '), ORDER_STATUS[r.orderStatus], r.needByDate ? `Need by ${UI.fmtDate(r.needByDate)}` : `Added ${UI.fmtStamp(r.createdAt)}`],
      bookings: () => [APPT_TYPE[r.audience] || r.audience, r.saleAmountCents > 0 ? UI.money(r.saleAmountCents) : '', `${UI.fmtDate(r.slot?.date)}, ${UI.fmtTime(r.slot?.time)} · ${APPT_STATUS[r.staffStatus] || r.staffStatus}`],
    };
    const [title, right, sub] = parts[type]();
    return `<li><button type="button" data-open-record="${esc(r.id)}"><span>${esc(title)}</span><span class="${type === 'bookings' ? 'amount' : 'muted'}">${esc(right || '')}</span><small>${esc(sub)}</small></button></li>`;
  }

  function personHtml(c) {
    const group = (title, type) => (c[type].length ? `<h4>${title}</h4><ul class="history">${c[type].map((r) => historyItem(type, r)).join('')}</ul>` : '');
    // A number given under another name says so, so nobody calls the wrong person.
    const contacts = c.contacts.map((x) => `${x.name && x.name !== c.name ? `<p class="muted person__alias">Given as ${esc(x.name)}</p>` : ''}${UI.contactHtml(x, x.name || c.name)}`);
    return `
      <section class="person">
        <h3>${esc(c.name)}</h3>
        ${c.otherNames.length ? `<p class="muted">Also listed as ${esc(c.otherNames.join(', '))}</p>` : ''}
        ${contacts.join('') || UI.contactHtml({}, c.name)}
        ${c.emails.length ? `<p class="muted">${esc(c.emails.join(', '))}</p>` : ''}
        ${c.sharesWith.length ? `<p class="muted">Same phone or email as ${esc(c.sharesWith.join(', '))}</p>` : ''}
        ${c.totalSpentCents ? `<p class="person__spent"><b>${UI.money(c.totalSpentCents)}</b> in recorded sales</p>` : ''}
        ${group('Appointments', 'bookings')}${group('Tailoring', 'intakes')}${group('Special orders', 'orders')}
      </section>`;
  }

  async function search(query) {
    requestId += 1;
    const mine = requestId;
    if (query.length < MIN_QUERY) {
      body.innerHTML = '<p class="muted">Type a name, phone number, email or ticket number to see everything that customer has with the store.</p>';
      return;
    }
    try {
      const { customers } = await api(`/api/admin/customer-search?q=${encodeURIComponent(query)}`);
      if (mine !== requestId) return;
      records = new Map();
      body.innerHTML = customers.length ? customers.map(personHtml).join('')
        : `<div class="empty"><b>No customer found</b>Nothing matches “${esc(query)}”.</div>`;
    } catch (e) {
      if (mine === requestId) body.innerHTML = `<div class="empty"><b>Could not search</b>${esc(e.message)}</div>`;
    }
  }

  function layout() {
    const covering = !panel.hidden && !wide.matches;
    scrim.hidden = !covering;
    document.querySelector('.page').inert = covering;
    document.querySelector('.topbar').inert = covering;
    document.body.classList.toggle('has-panel', !panel.hidden);
  }

  function open(query = '') {
    if (panel.hidden) opener = document.activeElement;
    panel.hidden = false;
    layout();
    input.value = query;
    // Looking someone up from a row shouldn't pop the iPad keyboard.
    if (!query) input.focus();
    search(query);
  }

  function close() {
    panel.hidden = true;
    layout();
    opener?.focus?.();
  }

  function openRecord({ type, record }) {
    const editor = window.GASWRecords?.[type];
    if (editor) editor.openEdit(record);
    else window.location.href = `/staff/intakes#open=${record.id}`;
  }

  async function openRecordById(id) {
    try {
      const { customers } = await api(`/api/admin/customer-search?q=${encodeURIComponent(id)}`);
      const found = customers.flatMap((c) => ['intakes', 'orders', 'bookings'].flatMap((type) => c[type].map((record) => ({ type, record }))))
        .find((x) => x.record.id === id);
      if (found) openRecord(found);
      else toast('That record no longer exists.', { error: true });
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => search(input.value.trim()), 250);
  });
  scrim.addEventListener('click', close);
  wide.addEventListener('change', layout);
  document.addEventListener('gasw:changed', () => { if (!panel.hidden) search(input.value.trim()); });
  document.addEventListener('click', (e) => {
    const person = e.target.closest('[data-customer]');
    const record = e.target.closest('[data-open-record]');
    if (person) open(person.dataset.customer);
    else if (record) openRecord(records.get(record.dataset.openRecord));
    else if (e.target.closest('[data-action="find-customer"]')) open();
    else if (e.target.closest('[data-panel-close]')) close();
  });
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && !panel.hidden) close();
    const typing = e.target.closest?.('input, select, textarea');
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      open();
    }
  });

  window.GASWCustomers = { open, openRecordById };
})();
