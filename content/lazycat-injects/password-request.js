// Only requests explicitly marked by the PilotDeck login form use saved credentials.
(() => {
  const key = 'pilotdeck1.native-login.v1';
  const header = 'X-LazyCat-PilotDeck-Login';
  const path = ctx.request.path;
  const mode = ctx.headers.get(header);
  if (mode) ctx.headers.del(header);
  if (!ctx.safe_uid || ctx.request.method !== 'POST') return;
  const sameOrigin = ctx.headers.get('Origin') === 'https://' + ctx.request.host &&
    ctx.headers.get('Sec-Fetch-Site') !== 'cross-site';
  if (!sameOrigin) {
    if (mode) ctx.response.send(403);
    return;
  }
  if (path === '/api/auth/logout') {
    const saved = ctx.persist.get(key);
    if (saved) ctx.persist.set(key, { ...saved, paused: true, revision: Date.now().toString(36) + Math.random().toString(36).slice(2) });
    return;
  }
  if (!mode || (path !== '/api/auth/login' && path !== '/api/auth/register')) return;
  const saved = ctx.persist.get(key);
  if (mode === 'remember') {
    let body;
    try { body = ctx.body.getJSON(); } catch { return; }
    if (typeof body?.username === 'string' && body.username && typeof body.password === 'string' && body.password) {
      ctx.flow.set(key, { mode, username: body.username, password: body.password, revision: saved?.revision || 0 });
    }
    return;
  }
  if (path !== '/api/auth/login') return ctx.response.send(400);
  if (mode === 'forget') {
    ctx.persist.del(key);
    return ctx.response.send(204);
  }
  if (mode !== 'auto' && mode !== 'manual') return ctx.response.send(400);
  if (!saved) return ctx.response.send(204);
  if (saved.paused && mode === 'auto') return ctx.response.send(409);
  ctx.flow.set(key, { mode, id: saved.id, username: saved.username, revision: saved.revision });
  ctx.body.set({ username: saved.username, password: saved.password }, { content_type: 'application/json' });
})();
