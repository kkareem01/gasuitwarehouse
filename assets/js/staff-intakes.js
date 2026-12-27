/* Tailoring Intakes tab. */

(function () {
  const UI = window.GASWUI;
  const L = window.GASWList;
  const { $r, esc, api, toast } = UI;

  const STATUSES = [
    { value: 'pending', label: 'Pending', tone: 'amber' },
    { value: 'sent', label: 'Sent to tailor', tone: 'blue' },
    { value: 'back', label: 'Back from tailor', tone: 'green' },
    { value: 'picked_up', label: 'Picked up', tone: 'grey' },
  ];
  const ITEMS = ['Hem', 'Waist', 'Sleeves', 'Shirt', 'Jacket', 'Vest', 'Slim Pants'];

  let editing = null;

  const splitNotes = (text) => String(text || '').split(',').map((s) => s.trim()).filter(Boolean);

  /* `mixed` labels the row where tailoring and orders share one list. */
  function renderRow(r, { mixed } = {}) {
    const done = r.tailorStatus === 'picked_up';
    const ticket = r.ticketNumber ? `<b>Ticket ${esc(r.ticketNumber)}</b> · ` : '';
    return `
      <li class="row ${L.urgencyClass(r.needByDate, done)}">
        ${L.whoHtml({ id: r.id, name: UI.fullName(r), contact: r, meta: `${ticket}Added ${UI.fmtStamp(r.createdAt)}` })}
        <div class="what">
          ${mixed ? '<div class="muted">Tailoring</div>' : ''}
          <div class="what__title">${esc(r.tailoringNotes)}</div>
          ${r.additionalNotes ? `<div class="what__note">${L.clip(r.additionalNotes, r.id)}</div>` : ''}
        </div>
        ${L.whenHtml(r.needByDate, { done })}
        <div class="controls">
          ${L.statusSelect({ id: r.id, status: r.tailorStatus, statuses: STATUSES, label: UI.fullName(r) })}
          ${L.noticeHtml({
            id: r.id, ready: r.tailorStatus === 'back', hasContact: Boolean(r.phone || r.email),
            sentAt: r.pickupNoticeStatus === 'sent' ? r.pickupNoticeSentAt : null, label: 'Send pickup notice',
          })}
        </div>
      </li>`;
  }

  async function notify(record, again) {
    const sent = await L.sendNotice({ record, again, path: '/api/admin/intake-notify-ready', what: 'pickup notice' });
    if (sent) refresh();
  }

  const dialog = $r('intake-dialog');
  const sheet = UI.formDialog(dialog, {
    read() {
      const f = dialog.querySelector('form').elements;
      const picked = Array.from(dialog.querySelectorAll('.chip[aria-pressed="true"]')).map((c) => c.dataset.chip);
      return {
        firstName: f.firstName.value, lastName: f.lastName.value,
        phone: f.phone.value, email: f.email.value,
        ticketNumber: f.ticketNumber.value,
        tailoringNotes: [...picked, ...splitNotes(f.otherTailoring.value)].join(', '),
        needByDate: f.needByDate.value,
        additionalNotes: f.additionalNotes.value,
      };
    },
    async onSave(fields, changed) {
      if (!Object.keys(changed).length) return;
      await api('/api/admin/intake-edit', { body: { ...changed, id: editing.id } });
      toast('Intake saved');
      refresh();
    },
    async onDelete() {
      const yes = await UI.confirmDialog({
        title: `Delete ${UI.fullName(editing)}’s intake?`, message: 'This cannot be undone.', confirm: 'Delete', danger: true,
      });
      if (!yes) return false;
      await api('/api/admin/intake-delete', { body: { id: editing.id } });
      toast('Intake deleted');
      refresh();
      return true;
    },
  });

  function openEdit(record) {
    editing = record;
    const f = sheet.form.elements;
    ['firstName', 'lastName', 'phone', 'email', 'ticketNumber', 'needByDate', 'additionalNotes']
      .forEach((name) => { f[name].value = record[name] || ''; });
    const notes = splitNotes(record.tailoringNotes);
    // Anything typed that isn't one of the buttons goes in "Other tailoring",
    // so saving never drops it.
    f.otherTailoring.value = notes.filter((n) => !ITEMS.includes(n)).join(', ');
    $r('intake-chips').innerHTML = ITEMS.map((item) => `<button type="button" class="chip" data-chip="${item}" aria-pressed="${notes.includes(item)}">${item}</button>`).join('');
    $r('intake-id').textContent = record.id;
    sheet.open();
  }

  dialog.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
    sheet.markDirty();
  });

  const list = L.createList({
    view: 'intakes', endpoint: '/api/admin/intakes', key: 'intakes', noun: 'intakes', csvName: 'intakes',
    statuses: STATUSES, firstStatus: 'pending',
    searchHint: 'Name, phone or ticket',
    columns: ['Customer', 'Contact', 'Tailoring', 'Need by', ['Status', 'Notify']],
    renderRow,
    statusOf: (r) => r.tailorStatus,
    withStatus: (tailorStatus) => ({ tailorStatus }),
    saveStatus: (id, tailorStatus, { undo }) => api('/api/admin/intake-status', { body: { id, tailorStatus, undo } }),
    onEdit: openEdit,
    onNotify: notify,
  });

  function refresh() {
    list.load();
    document.dispatchEvent(new CustomEvent('gasw:changed'));
  }

  window.GASWRecords = { ...window.GASWRecords, intakes: { renderRow, openEdit, notify, changeStatus: list.changeStatus, statusOf: list.statusOf, label: (r) => STATUSES.find((s) => s.value === r.tailorStatus)?.label } };
})();
