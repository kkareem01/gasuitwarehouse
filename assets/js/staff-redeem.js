/* Redeem page: look up a gift code and mark it handed over. */

(function () {
  const UI = window.GASWUI;
  const { $r, esc, api } = UI;
  const CODE_RE = /^GIFT-[A-Z2-9]{6}$/;
  const STATUS = { issued: 'Ready to redeem', redeemed: 'Redeemed', reserved: 'Reserved, no appointment yet', expired: 'Expired', noshow: 'No-show' };

  const form = $r('lookup-form');
  const input = form.elements.code;
  let current = null;

  function notice(kind, message) {
    const el = $r('notice');
    el.dataset.kind = kind || '';
    el.textContent = message || '';
    el.hidden = !message;
  }

  function render(code) {
    current = code;
    const el = $r('ticket');
    el.hidden = !code;
    if (!code) return;
    const facts = [
      ['Status', STATUS[code.status] || code.status],
      ['Customer', code.customer.firstName || '—'],
      ['Gift', code.offer?.name || '—'],
      code.booking && ['Appointment', `${UI.fmtDate(code.booking.date)}, ${UI.fmtTime(code.booking.time)}`],
      code.redeemedAt && ['Redeemed', new Date(code.redeemedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })],
      code.redeemedByStaff && ['By', code.redeemedByStaff],
    ].filter(Boolean);
    el.innerHTML = `
      <div class="ticket__code">${esc(code.code)}</div>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${code.status === 'issued' ? '<button type="button" class="btn btn-primary" data-redeem>Mark as redeemed</button>' : ''}
      <button type="button" class="btn" data-reset>Look up another code</button>`;
  }

  const LOOKUP_NOTES = {
    redeemed: ['warn', 'This code has already been used.'],
    expired: ['error', 'This code has expired and can’t be redeemed.'],
    noshow: ['error', 'This customer missed their appointment, so the code can’t be redeemed.'],
    reserved: ['warn', 'This customer hasn’t booked an appointment yet, so the code isn’t active.'],
  };

  async function lookup() {
    notice();
    render(null);
    const typed = input.value.toUpperCase().trim();
    const code = typed && !typed.startsWith('GIFT-') ? `GIFT-${typed}` : typed;
    if (!CODE_RE.test(code)) return notice('error', 'Codes look like GIFT-XXXXXX, with 6 letters or numbers at the end.');
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const j = await api(`/api/admin/lookup-code?code=${encodeURIComponent(code)}`);
      render(j.code);
      notice(...(LOOKUP_NOTES[j.code.status] || []));
      input.blur();
    } catch (e) {
      notice('error', /no longer exists/.test(e.message) ? 'No gift matches that code. Check it against the customer’s email or text.' : e.message);
    } finally {
      btn.disabled = false;
    }
    return undefined;
  }

  async function redeem(btn) {
    btn.disabled = true;
    try {
      const j = await api('/api/admin/redeem', { body: { code: current.code } });
      render(j.code);
      notice('success', `Redeemed. Hand ${j.code.customer.firstName || 'the customer'} their ${j.code.offer?.name || 'gift'}.`);
    } catch (e) {
      await lookup();
      if (current?.status === 'issued') notice('error', e.message);
    }
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); lookup(); });
  $r('ticket').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-redeem]');
    if (btn) redeem(btn);
    if (e.target.closest('[data-reset]')) {
      notice();
      render(null);
      input.value = '';
      input.focus();
    }
  });
})();
