/* Special Orders tab. */

(function () {
  const UI = window.GASWUI;
  const L = window.GASWList;
  const { $r, esc, api, toast } = UI;

  const STATUSES = [
    { value: 'pending', label: 'Pending', tone: 'amber' },
    { value: 'ordered', label: 'Ordered', tone: 'blue' },
    { value: 'arrived', label: 'Arrived', tone: 'green' },
    { value: 'picked_up', label: 'Picked up', tone: 'grey' },
  ];
  const ITEM_LABELS = { suit: 'Suit', shirt: 'Shirt', shoes: 'Shoes', accessory: 'Accessory', other: 'Other' };
  const FIELDS = ['firstName', 'lastName', 'phone', 'email', 'itemType', 'color', 'size', 'description', 'needByDate', 'additionalNotes'];

  let editing = null; // null while adding a new order

  const itemTitle = (r) => [ITEM_LABELS[r.itemType] || 'Item', r.color, r.size && `size ${r.size}`].filter(Boolean).join(' · ');

  function renderRow(r, { mixed } = {}) {
    const done = r.orderStatus === 'picked_up';
    const notes = [r.description, r.additionalNotes].filter(Boolean).join('\n');
    return `
      <li class="row ${L.urgencyClass(r.needByDate, done)}">
        ${L.whoHtml({ id: r.id, name: UI.fullName(r), contact: r, meta: `Added ${UI.fmtStamp(r.createdAt)}` })}
        <div class="what">
          ${mixed ? '<div class="muted">Special order</div>' : ''}
          <div class="what__title">${esc(itemTitle(r))}</div>
          ${notes ? `<div class="what__note">${L.clip(notes, r.id)}</div>` : ''}
        </div>
        ${L.whenHtml(r.needByDate, { done })}
        <div class="controls">
          ${L.statusSelect({ id: r.id, status: r.orderStatus, statuses: STATUSES, label: UI.fullName(r) || itemTitle(r) })}
          ${L.noticeHtml({
            id: r.id, ready: r.orderStatus === 'arrived', hasContact: Boolean(r.phone || r.email),
            sentAt: r.arrivalNoticeStatus === 'sent' ? r.arrivalNoticeSentAt : null, label: 'Send arrival notice',
          })}
        </div>
      </li>`;
  }

  async function notify(record, again) {
    const sent = await L.sendNotice({ record, again, path: '/api/admin/special-order-notify-arrived', what: 'arrival notice' });
    if (sent) refresh();
  }

  const dialog = $r('order-dialog');
  const sheet = UI.formDialog(dialog, {
    read() {
      const f = dialog.querySelector('form').elements;
      return Object.fromEntries(FIELDS.map((name) => [name, f[name].value.trim()]));
    },
    async onSave(fields, changed) {
      if (editing && !Object.keys(changed).length) return;
      if (editing) await api('/api/admin/special-order-edit', { body: { ...changed, id: editing.id } });
      else await api('/api/admin/special-order-create', { body: fields });
      toast(editing ? 'Order saved' : 'Special order added');
      refresh();
    },
    async onDelete() {
      const yes = await UI.confirmDialog({
        title: `Delete this order${UI.fullName(editing) ? ` for ${UI.fullName(editing)}` : ''}?`,
        message: 'This cannot be undone.', confirm: 'Delete', danger: true,
      });
      if (!yes) return false;
      await api('/api/admin/special-order-delete', { body: { id: editing.id } });
      toast('Order deleted');
      refresh();
      return true;
    },
  });

  function open(record) {
    editing = record || null;
    const f = sheet.form.elements;
    FIELDS.forEach((name) => { f[name].value = record?.[name] || (name === 'itemType' ? 'suit' : ''); });
    $r('order-title').textContent = record ? 'Edit special order' : 'New special order';
    dialog.querySelector('[data-delete]').hidden = !record;
    dialog.querySelector('[type="submit"]').textContent = record ? 'Save changes' : 'Add order';
    sheet.open();
  }

  const list = L.createList({
    view: 'special-orders', endpoint: '/api/admin/special-orders', key: 'orders', noun: 'orders', csvName: 'special-orders',
    statuses: STATUSES, firstStatus: 'pending',
    searchHint: 'Name, phone or item',
    columns: ['Customer', 'Contact', 'Item', 'Need by', ['Status', 'Notify']],
    renderRow,
    statusOf: (r) => r.orderStatus,
    withStatus: (orderStatus) => ({ orderStatus }),
    saveStatus: (id, orderStatus, { undo }) => api('/api/admin/special-order-status', { body: { id, orderStatus, undo } }),
    onEdit: open,
    onNotify: notify,
  });

  function refresh() {
    list.load();
    document.dispatchEvent(new CustomEvent('gasw:changed'));
  }

  document.querySelector('[data-action="new-order"]').addEventListener('click', () => open(null));

  window.GASWRecords = { ...window.GASWRecords, orders: { renderRow, openEdit: open, notify, changeStatus: list.changeStatus, statusOf: list.statusOf, itemTitle, label: (r) => STATUSES.find((s) => s.value === r.orderStatus)?.label } };
})();
