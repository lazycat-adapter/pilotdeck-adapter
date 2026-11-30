(async () => {
  const form = document.getElementById('enroll');
  const status = document.getElementById('status');
  const password = document.getElementById('new-password');
  const confirmation = document.getElementById('confirmation');
  const skip = document.getElementById('continue');

  async function post(route, body, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    return fetch('/api/auth/oidc/' + route, {
      method:'POST', headers, body:JSON.stringify(body), credentials:'same-origin', cache:'no-store'
    });
  }

  try {
    const response = await post('session', {});
    if (!response.ok) throw new Error();
    const session = await response.json();
    localStorage.setItem('auth-token', session.token);
    if (!session.canEnroll) return location.replace('/');

    status.textContent = '已验证旧账户。设置密码后，可在登录页使用此用户名和密码进入同一工作区。';
    document.getElementById('account').value = session.user.username;
    form.hidden = false;
    skip.hidden = false;
    skip.addEventListener('click', () => location.replace('/'));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (password.value !== confirmation.value) {
        status.textContent = '两次输入的密码不同。请重新确认密码。';
        return;
      }
      const submit = form.querySelector('button');
      submit.disabled = true;
      try {
        const result = await post('password', { password: password.value }, session.token);
        if (result.ok) {
          form.reset();
          return location.replace('/');
        }
        status.textContent = result.status === 400
          ? '密码至少需要 6 个字符，UTF-8 编码后最多 72 字节。'
          : '密码未保存。请重新进行懒猫验证后再试。';
      } catch {
        status.textContent = '无法连接 PilotDeck。请检查网络后重试。';
      } finally {
        submit.disabled = false;
      }
    });
  } catch {
    status.textContent = '登录未完成。请返回 PilotDeck，重新使用旧账户登录。';
  }
})();
