// Runs only on the signed-in user's PilotDeck landing page.
(() => {
  if (window !== window.top || location.pathname !== '/' || !ctx.safe_uid || !ctx.persist) return;
  const key = 'pilotdeck.native-login.v1';
  const attempted = key + '.attempted';
  const sessionKey = 'auth-token';

  function button(form, label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    form.append(element);
    return element;
  }

  async function mount(form, user, pass, confirm) {
    if (form.dataset.lazycatLogin) return;
    form.dataset.lazycatLogin = '1';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    form.append(status);
    let busy = false;
    const submit = form.querySelector('button[type="submit"]');
    if (!submit) return;
    // Both the native button and Enter submit this form. Handle it once, before
    // React's delegated handler, so registration cannot send two requests.
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!form.reportValidity() || busy) return;
      if (confirm && (confirm.value !== pass.value || pass.value.length < 6 || user.value.trim().length < 3)) {
        status.textContent = '用户名至少 3 个字符，密码至少 6 个字符，且两次输入必须一致。';
        return;
      }
      await authenticate(user.value.trim(), pass.value, null);
    }, true);

    async function authenticate(username, password, expectedId) {
      if (!username || !password || busy || !form.isConnected) return;
      busy = true;
      submit.disabled = true;
      try {
        const response = await fetch('/api/auth/' + (confirm ? 'register' : 'login'), {
          method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
        });
        if (!response.ok) throw new Error();
        const { success, token, user: account } = await response.json();
        if (!success || !Number.isSafeInteger(account?.id) || account.username !== username ||
            typeof token !== 'string' || !token || (expectedId !== null && account.id !== expectedId)) throw new Error();
        // An explicit sign-in elsewhere takes precedence while this request is in flight.
        if (!form.isConnected || localStorage.getItem(sessionKey)) return;
        if (expectedId === null) {
          try {
            await ctx.persist.set(key, { username, password, id: account.id });
          } catch {
            // Account creation/login already succeeded. The normal session must remain usable.
            status.textContent = '已登录，微服未能记住本次凭据。';
          }
        }
        sessionStorage.setItem(attempted, '1');
        localStorage.setItem(sessionKey, token);
        location.reload();
      } catch {
        status.textContent = '未能登录或创建账号。请检查账号密码，也可以使用原来的懒猫 OIDC 入口。';
      } finally {
        busy = false;
        submit.disabled = false;
      }
    }

    let saved;
    try { saved = await ctx.persist.get(key); } catch { return; }
    if (!saved || !form.isConnected) return;
    button(form, '清除已记住的账号 / Forget account', async event => {
      sessionStorage.setItem(attempted, '1');
      try {
        await ctx.persist.del(key);
        event.target.remove();
        status.textContent = '已清除。';
      } catch { status.textContent = '清除失败，请重试。'; }
    });
    if (confirm || localStorage.getItem(sessionKey) || sessionStorage.getItem(attempted) ||
        user.value || pass.value || !Number.isSafeInteger(saved.id) ||
        typeof saved.username !== 'string' || typeof saved.password !== 'string') return;
    sessionStorage.setItem(attempted, '1');
    // Submit only to the native same-origin endpoint. Do not expose the password to a workspace DOM.
    await authenticate(saved.username, saved.password, saved.id);
  }

  let lastToken;
  function scan() {
    const token = localStorage.getItem(sessionKey);
    if (token) {
      // Preserve logout in this tab only after the native server accepts the
      // existing session. An expired token on a new visit must allow sign-in.
      if (token !== lastToken) {
        lastToken = token;
        fetch('/api/auth/user', {
          headers: { Authorization: 'Bearer ' + token }, credentials: 'same-origin',
          redirect: 'error', cache: 'no-store',
        }).then(response => {
          if (response.ok && localStorage.getItem(sessionKey) === token) sessionStorage.setItem(attempted, '1');
        }).catch(() => {});
      }
      return;
    }
    const user = document.querySelector('#root form input#username[autocomplete="username"]');
    const form = user?.form;
    const pass = form?.querySelector('input#password[type="password"]');
    if (!pass || !['current-password', 'new-password'].includes(pass.autocomplete)) return;
    const confirm = form.querySelector('input#confirmPassword[type="password"][autocomplete="new-password"]');
    if ((pass.autocomplete === 'new-password') !== Boolean(confirm)) return;
    void mount(form, user, pass, confirm);
  }
  // ProtectedRoute mounts the login/setup form after the auth status request.
  if (!window.__pilotdeckLazyCatAuthObserver) {
    window.__pilotdeckLazyCatAuthObserver = new MutationObserver(scan);
    window.__pilotdeckLazyCatAuthObserver.observe(document.documentElement, { childList: true, subtree: true });
    scan();
  }
})();
