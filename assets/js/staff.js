/* Staff sign-in gate. Loaded first on every /staff/* page.

   The page starts hidden (html.gasw-staff-locked) until GET /api/admin/session
   says this device holds a valid session cookie; POST /api/admin/login sets
   that cookie for 30 days. The server enforces the real gate: every
   /api/admin/* endpoint 401s without the cookie, so hiding is only cosmetic.

   The legacy Bearer STAFF_TOKEN still works as break-glass: a token saved in
   localStorage rides along on every admin request. */

(function () {
  const TOKEN_KEY = 'gasw-staff-token';
  const LOCK_CLASS = 'gasw-staff-locked';
  const LOGIN_ID = 'gasw-staff-login';

  const LOGIN_ERRORS = {
    expired: 'Enter the staff password again to carry on.',
    BAD_PASSWORD: 'Wrong password. Try again.',
    TOO_MANY_ATTEMPTS: 'Too many tries. Wait a few minutes and try again.',
    PASSWORD_NOT_CONFIGURED: 'No staff password is set on the server yet (STAFF_PASSWORD).',
    SESSION_SECRET_NOT_CONFIGURED: 'Server is missing STAFF_TOKEN / STAFF_SESSION_SECRET to sign the login.',
    NETWORK: 'Network error. Check the connection and try again.',
  };

  /* Resolves to whether this device is signed in. adminFetch awaits it so the
     page modules don't fire requests that are bound to fail behind the gate. */
  let sessionReady = null;

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; }
  }
  function clearToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* storage blocked */ }
  }

  function buildLogin() {
    const existing = document.getElementById(LOGIN_ID);
    if (existing) return existing;
    // A dialog, so it can sit above a half-filled form without closing it.
    const el = document.createElement('dialog');
    el.id = LOGIN_ID;
    el.setAttribute('aria-label', 'Staff sign in');
    el.innerHTML = `
      <form novalidate>
        <h1>GA Suit Warehouse</h1>
        <p>Enter the staff password. This device stays signed in for 30 days.</p>
        <label class="field">Staff password
          <input type="password" name="password" autocomplete="current-password"
                 autocapitalize="off" autocorrect="off" spellcheck="false" />
        </label>
        <div class="form-error" role="alert" hidden></div>
        <button type="submit" class="btn btn-primary">Sign in</button>
      </form>`;
    document.body.appendChild(el);
    el.addEventListener('cancel', (e) => e.preventDefault());
    el.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      submitLogin(el);
    });
    return el;
  }

  function setLoginError(el, message) {
    const box = el.querySelector('.form-error');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function showLogin({ configured = true, reason = '' } = {}) {
    document.documentElement.classList.add(LOCK_CLASS);
    const el = buildLogin();
    if (!el.open) el.showModal();
    setLoginError(el, configured ? LOGIN_ERRORS[reason] : LOGIN_ERRORS.PASSWORD_NOT_CONFIGURED);
    el.querySelector('input').focus();
  }

  async function submitLogin(el) {
    const input = el.querySelector('input');
    const btn = el.querySelector('button');
    if (!input.value) return setLoginError(el, 'Enter the password.');

    setLoginError(el, '');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password: input.value }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) {
        // Someone was mid-form when the sign-in ran out: hand it back as it was.
        if (document.querySelector(`dialog[open]:not(#${LOGIN_ID})`)) {
          input.value = '';
          btn.disabled = false;
          btn.textContent = 'Sign in';
          document.documentElement.classList.remove(LOCK_CLASS);
          el.close();
          return undefined;
        }
        // Otherwise reload so every module runs its first load with the cookie.
        window.location.reload();
        return undefined;
      }
      input.value = '';
      setLoginError(el, LOGIN_ERRORS[j.error] || 'Could not sign in. Try again.');
    } catch (_) {
      setLoginError(el, LOGIN_ERRORS.NETWORK);
    }
    btn.disabled = false;
    btn.textContent = 'Sign in';
    return undefined;
  }

  /* The portal could not reach the server, which is not the same as being
     signed out: say so, and try again as soon as the connection is back. */
  function showOffline() {
    const el = document.createElement('div');
    el.id = LOGIN_ID;
    el.innerHTML = `
      <main>
        <h1>No connection</h1>
        <p>The staff portal could not be reached. You are still signed in. Check the Wi-Fi, then try again.</p>
        <button type="button" class="btn btn-primary">Try again</button>
      </main>`;
    document.body.appendChild(el);
    const retry = () => window.location.reload();
    el.querySelector('button').addEventListener('click', retry);
    window.addEventListener('online', retry);
  }

  async function logout() {
    clearToken();
    try {
      await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (_) { /* the reload below shows the real state either way */ }
    window.location.reload();
  }

  async function guardPage() {
    let state = null;
    try {
      const res = await authedFetch('/api/admin/session');
      const j = await res.json();
      if (j.ok) state = { authed: Boolean(j.authed), configured: j.configured !== false };
    } catch (_) { /* unreachable, handled below */ }
    if (!state) {
      showOffline();
      return false;
    }
    if (state.authed) document.documentElement.classList.remove(LOCK_CLASS);
    else showLogin({ configured: state.configured });
    return state.authed;
  }

  function authedFetch(path, opts = {}) {
    const token = getToken();
    const headers = { ...(opts.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    return fetch(path, { ...opts, headers, credentials: 'same-origin' });
  }

  /* fetch that waits for the session check and re-opens the sign-in screen on
     401. Pass { silent: true } for background refreshes: they must never
     interrupt someone; the next tap will ask for the password instead. */
  async function adminFetch(path, opts = {}) {
    const { silent = false, ...fetchOpts } = opts;
    if (!(await sessionReady)) {
      return new Response(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    const res = await authedFetch(path, fetchOpts);
    if (res.status === 401 && !silent) showLogin({ reason: 'expired' });
    return res;
  }

  window.GASWStaff = { adminFetch, logout };
  sessionReady = guardPage();
})();
