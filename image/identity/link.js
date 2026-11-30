// The upstream UI mounts its login form after the auth-status request completes.
(() => {
  const selector = 'input#password[name="password"][autocomplete="current-password"]';
  function addRecoveryLink(input) {
    const form = input?.form;
    if (!form?.querySelector('input#username[name="username"]') || form.querySelector('[data-lazycat-recovery]')) return;
    const link = document.createElement('a');
    link.dataset.lazycatRecovery = '';
    link.href = '/api/auth/oidc/login';
    link.className = 'block text-center text-sm underline';
    link.textContent = '使用原懒猫 OIDC 账户登录';
    form.append(link);
  }

  const root = document.getElementById('root');
  if (!root) return;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element) {
          addRecoveryLink(node.matches(selector) ? node : node.querySelector(selector));
        }
      }
    }
  });
  observer.observe(root, { childList:true, subtree:true });
  addRecoveryLink(root.querySelector(selector));
})();
