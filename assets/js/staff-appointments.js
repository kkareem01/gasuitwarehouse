/* Appointments tab: online bookings plus phone and walk-in ones added by
   staff, their outcome, and the sale amount. */

(function () {
  const UI = window.GASWUI;
  const L = window.GASWList;
  const { $r, esc, api, toast } = UI;

  const STATUSES = [
    { value: 'new', label: 'Booked', tone: 'blue' },
    { value: 'no_show', label: 'No-show', tone: 'red' },
    { value: 'showed', label: 'Showed', tone: 'grey' },
    { value: 'closed', label: 'Closed', tone: 'green' },
  ];
  const TYPES = {
    general: 'Styling session',
    weddings: 'Wedding fitting',
    prom: 'Prom appointment',
    tuxedos: 'Tuxedo appointment',
  };
  // Questions each booking form asks (lib/audiences.mjs), with staff labels.
  const QUESTIONS = {
    weddings: [['eventDate', 'Wedding date'], ['partySize', 'Party size'], ['priorities', 'Notes']],
    general: [['occasion', 'Occasion'], ['eventDate', 'Needed by'], ['notes', 'Notes']],
    prom: [['eventDate', 'Prom date'], ['partySize', 'Group size'], ['notes', 'Notes']],
    tuxedos: [['occasion', 'Occasion'], ['eventDate', 'Event date'], ['notes', 'Notes']],
  };
  const MAX_SALE_DOLLARS = 50000;

  let editing = null; // null while adding a new appointment
  let selling = null;

  const typeOf = (b) => TYPES[b.audience] || b.audience || 'Appointment';
  const labelFor = (audience, key) => (QUESTIONS[audience] || []).find(([k]) => k === key)?.[1]
    || key.replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());

  function detailsHtml(b) {
    const rows = (QUESTIONS[b.audience] || [])
      .map(([key, label]) => [key, label, String(b.answers?.[key] ?? '').trim()])
      .filter(([, , value]) => value)
      .map(([key, label, value]) => `<div><dt>${esc(label)}</dt><dd>${key === 'eventDate' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? esc(UI.fmtDate(value)) : L.clip(value, b.id)}</dd></div>`);
    return rows.length ? `<dl>${rows.join('')}</dl>` : '';
  }

  /* Nothing to sell before the day of the visit, or after a no-show. */
  function saleHtml(b) {
    const cents = b.saleAmountCents;
    if (cents == null && (UI.daysUntil(b.slot?.date) > 0 || b.staffStatus === 'no_show')) return '';
    const label = cents == null ? 'Add sale' : cents === 0 ? 'No purchase' : UI.money(cents);
    const spoken = cents == null ? 'Add sale' : `Sale: ${label}. Edit`;
    return `<button type="button" class="btn" data-sale="${esc(b.id)}" aria-label="${esc(spoken)} for ${esc(UI.fullName(b.customer))}">${esc(label)}</button>`;
  }

  function renderRow(b, { mixed } = {}) {
    const needsOutcome = b.staffStatus === 'new' && UI.daysUntil(b.slot?.date) < 0;
    return `
      <li class="row row--appt ${needsOutcome ? 'is-urgent' : ''}">
        ${L.leadTimeHtml(b.slot, { short: mixed, needsOutcome })}
        ${L.whoHtml({ id: b.id, name: UI.fullName(b.customer), contact: b.customer || {}, meta: `Added ${UI.fmtStamp(b.createdAt)}` })}
        <div class="what"><div class="what__title">${esc(typeOf(b))}</div>${detailsHtml(b)}</div>
        <div class="controls">
          ${L.statusSelect({ id: b.id, status: b.staffStatus, statuses: STATUSES, label: UI.fullName(b.customer) })}
          ${saleHtml(b)}
        </div>
      </li>`;
  }

  // --- add / edit ---------------------------------------------------------

  const dialog = $r('appt-dialog');

  function readAnswers() {
    return Object.fromEntries(Array.from(dialog.querySelectorAll('[data-answer]')).map((el) => [el.dataset.answer, el.value.trim()]));
  }

  function renderAnswers(audience, answers) {
    const keys = [...new Set([...(QUESTIONS[audience] || []).map(([k]) => k), ...Object.keys(answers)])];
    $r('appt-answers').innerHTML = keys.map((key) => {
      const label = esc(labelFor(audience, key));
      const value = esc(answers[key] ?? '');
      if (/notes|priorities/i.test(key)) return `<label class="field">${label}<textarea data-answer="${esc(key)}" maxlength="500">${value}</textarea></label>`;
      return `<label class="field">${label}<input type="${key === 'eventDate' ? 'date' : 'text'}" data-answer="${esc(key)}" maxlength="500" value="${value}" /></label>`;
    }).join('');
  }

  const sheet = UI.formDialog(dialog, {
    read() {
      const f = dialog.querySelector('form').elements;
      return {
        firstName: f.firstName.value, lastName: f.lastName.value,
        phone: f.phone.value, email: f.email.value.trim(),
        slotDate: f.slotDate.value, slotTime: f.slotTime.value,
        smsConsent: f.smsConsent.checked,
        answers: readAnswers(),
      };
    },
    async onSave(fields, changed) {
      if (editing && !Object.keys(changed).length) return;
      if (!fields.slotDate || !fields.slotTime) throw new Error('Pick a date and a time.');
      if (editing) await api('/api/admin/booking-edit', { body: { ...changed, id: editing.id } });
      else await api('/api/admin/booking-create', { body: { ...fields, audience: sheet.form.elements.audience.value } });
      toast(editing ? 'Appointment saved' : `Appointment added for ${UI.fmtDate(fields.slotDate)}, ${UI.fmtTime(fields.slotTime)}`);
      refresh();
    },
    async onDelete() {
      const yes = await UI.confirmDialog({
        title: `Delete ${UI.fullName(editing.customer) || 'this'}’s appointment?`,
        message: 'This frees the time slot and stops reminders. It cannot be undone.', confirm: 'Delete', danger: true,
      });
      if (!yes) return false;
      await api('/api/admin/booking-delete', { body: { id: editing.id } });
      toast('Appointment deleted');
      refresh();
      return true;
    },
  });

  function open(b) {
    editing = b || null;
    const f = sheet.form.elements;
    ['firstName', 'lastName', 'phone', 'email'].forEach((name) => { f[name].value = b?.customer?.[name] || ''; });
    f.audience.value = b ? b.audience : 'general';
    f.audience.disabled = Boolean(b);
    f.slotDate.value = b ? b.slot?.date || '' : UI.todayYmd();
    f.slotTime.value = b?.slot?.time || '';
    f.smsConsent.checked = Boolean(b?.consent);
    renderAnswers(f.audience.value, b?.answers || {});
    $r('appt-title').textContent = b ? 'Edit appointment' : 'New appointment';
    dialog.querySelector('[data-delete]').hidden = !b;
    dialog.querySelector('[type="submit"]').textContent = b ? 'Save changes' : 'Add appointment';
    sheet.open();
  }

  sheet.form.elements.audience.addEventListener('change', (e) => {
    const typed = Object.fromEntries(Object.entries(readAnswers()).filter(([, v]) => v));
    renderAnswers(e.target.value, typed);
  });

  // --- sale ---------------------------------------------------------------------

  const saleSheet = UI.formDialog($r('sale-dialog'), {
    read() {
      const f = $r('sale-dialog').querySelector('form').elements;
      return { amount: f.amount.value, notes: f.notes.value.trim() };
    },
    async onSave({ amount, notes }) {
      const raw = amount.replace(/[$,\s]/g, '');
      const dollars = Number(raw);
      if (raw === '' || !Number.isFinite(dollars) || dollars < 0 || dollars > MAX_SALE_DOLLARS) {
        throw new Error('Enter a dollar amount between 0 and 50,000.');
      }
      const amountCents = Math.round(dollars * 100);
      await api('/api/admin/booking-sale', { body: { id: selling.id, amountCents, notes } });
      toast(amountCents === 0 ? 'Recorded: no purchase' : `Sale recorded: ${UI.money(amountCents)}`);
      refresh();
    },
    async onDelete() {
      const yes = await UI.confirmDialog({
        title: `Remove ${UI.fullName(selling.customer) || 'this'}’s sale?`,
        message: 'The appointment goes back to Booked, so you can pick what really happened.', confirm: 'Remove sale', danger: true,
      });
      if (!yes) return false;
      await api('/api/admin/booking-sale', { body: { id: selling.id, amountCents: null } });
      toast('Sale removed');
      refresh();
      return true;
    },
  });

  function openSale(b) {
    selling = b;
    const f = saleSheet.form.elements;
    f.amount.value = b.saleAmountCents == null ? '' : (b.saleAmountCents / 100).toFixed(2).replace(/\.00$/, '');
    f.notes.value = b.saleNotes || '';
    $r('sale-title').textContent = `Sale for ${UI.fullName(b.customer) || 'customer'}`;
    $r('sale-dialog').querySelector('[data-delete]').hidden = b.saleAmountCents == null;
    saleSheet.open();
    f.amount.focus();
  }

  // Closed means they bought, so ask for the amount right away.
  function afterStatus(b, status) {
    if (status === 'closed' && b.saleAmountCents == null) openSale(b);
  }

  const list = L.createList({
    view: 'appointments', endpoint: '/api/admin/bookings', key: 'bookings', noun: 'appointments', csvName: 'appointments',
    statuses: STATUSES, firstStatus: 'new',
    searchHint: 'Name, phone or email',
    headClass: 'rows-head--appt',
    columns: ['Time', 'Customer', 'Contact', 'Appointment', ['Status', 'Sale']],
    renderRow,
    statusOf: (b) => b.staffStatus,
    withStatus: (staffStatus) => ({ staffStatus }),
    saveStatus: async (id, staffStatus) => UI.setBadge((await api('/api/admin/booking-status', { body: { id, staffStatus } })).newCount),
    afterStatus,
    onEdit: open,
    onSale: openSale,
  });

  function refresh() {
    list.load();
    document.dispatchEvent(new CustomEvent('gasw:changed'));
  }

  document.querySelectorAll('[data-action="new-appointment"]').forEach((b) => b.addEventListener('click', () => open(null)));

  window.GASWRecords = { ...window.GASWRecords, bookings: { renderRow, openEdit: open, openSale, afterStatus, changeStatus: list.changeStatus, statusOf: list.statusOf, typeOf, label: (b) => STATUSES.find((s) => s.value === b.staffStatus)?.label || b.staffStatus } };
})();
