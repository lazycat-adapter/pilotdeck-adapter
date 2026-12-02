// The LazyCat ingress supplies saved credentials only to this instance's native login endpoint.
(() => {
  if (window !== window.top || location.pathname !== '/' || !ctx.safe_uid || window.__pilotdeckLazyCatLogin) return;
  const sessionKey = 'auth-token';
  function scan() {
    if (location.pathname !== '/' || localStorage.getItem(sessionKey)) return;
    const user = document.querySelector('#root form input#username[autocomplete="username"]');
    const form = user?.form;
    const pass = form?.querySelector('input#password[type="password"]');
    const submit = form?.querySelector('button[type="submit"]');
    if (!pass || !submit || form.dataset.lazycatLogin) return;
    const confirm = form.querySelector('input#confirmPassword[type="password"][autocomplete="new-password"]');
    if (pass.autocomplete !== (confirm ? 'new-password' : 'current-password')) return;
    form.dataset.lazycatLogin = '1';
    const label = document.createElement('label');
    const remember = document.createElement('input');
    remember.type = 'checkbox';
    remember.checked = true;
    label.append(remember, ' 在此微服用户的 PilotDeck 中记住账号和密码，下次自动登录');
    form.insertBefore(label, submit);
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    form.append(status);
    let attempt = 0;

    function button(text, action) {
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = text;
      element.addEventListener('click', action);
      form.append(element);
      return element;
    }

    let controls;
    function savedControls() {
      if (controls) return;
      controls = [
        button('使用已记住的账号登录', () => signIn('manual')),
        button('清除已记住的账号', async () => {
          ++attempt;
          try {
            const response = await post('forget');
            if (response.status !== 204) throw new Error();
            controls.forEach(element => element.remove());
            controls = null;
            status.textContent = '已清除。';
          } catch { status.textContent = '清除失败，请重试。'; }
        }),
      ];
    }

    function post(mode, body = {}) {
      return fetch('/api/auth/' + (confirm && mode === 'remember' ? 'register' : 'login'), {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-LazyCat-PilotDeck-Login': mode },
        body: JSON.stringify(body),
      });
    }

    async function signIn(mode, body) {
      const current = ++attempt;
      if (mode !== 'auto') submit.disabled = true;
      try {
        const response = await post(mode, body);
        if (current !== attempt || !form.isConnected || location.pathname !== '/') return;
        if (mode === 'auto' && response.status === 204) return;
        if (mode !== 'remember') savedControls();
        if (mode === 'auto' && response.status === 409) return;
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (result.success !== true || !Number.isSafeInteger(result.user?.id) ||
            typeof result.token !== 'string' || !result.token ||
            (body && result.user.username !== body.username)) throw new Error();
        if (current !== attempt || !form.isConnected || location.pathname !== '/' || localStorage.getItem(sessionKey) ||
            (mode === 'auto' && (user.value || pass.value))) return;
        localStorage.setItem(sessionKey, result.token);
        location.reload();
      } catch {
        if (current === attempt) status.textContent = '未能登录或创建账号，请检查账号和密码。';
      } finally {
        if (mode !== 'auto') submit.disabled = false;
      }
    }

    form.addEventListener('submit', event => {
      if (!remember.checked && !submit.disabled) {
        ++attempt;
        return; // PilotDeck's own handler performs ordinary sign-in.
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (submit.disabled || !form.reportValidity()) return;
      const username = user.value.trim();
      if (confirm && (confirm.value !== pass.value || pass.value.length < 6 || username.length < 3)) {
        status.textContent = '用户名至少 3 个字符，密码至少 6 个字符，且两次输入必须一致。';
        return;
      }
      void signIn('remember', { username, password: pass.value });
    }, true);
    if (!confirm && !user.value && !pass.value) void signIn('auto');
  }
  const observer = new MutationObserver(scan);
  window.__pilotdeckLazyCatLogin = observer;
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
