(() => {
  const key = 'pilotdeck1.native-login.v1';
  if (!ctx.safe_uid || ctx.status !== 200 || ctx.request.method !== 'POST' ||
      !['/api/auth/login', '/api/auth/register'].includes(ctx.request.path)) return;
  const request = ctx.flow.get(key);
  if (!request) return;
  let result;
  try { result = ctx.body.getJSON(); } catch { /* Validate the response below. */ }
  const valid = result?.success === true && typeof result.token === 'string' && result.token.length > 0 &&
    result.user?.username === request.username && Number.isSafeInteger(result.user.id);
  const saved = ctx.persist.get(key);
  if (request.mode === 'remember') {
    if (valid && (saved?.revision || 0) === request.revision) {
      ctx.persist.set(key, { username: request.username, password: request.password,
        id: result.user.id, revision: Date.now().toString(36) + Math.random().toString(36).slice(2), paused: false });
    }
    return;
  }
  // A logout, account replacement, or forget action can finish while the native server authenticates.
  if (!valid || !saved || result.user.id !== request.id || saved.revision !== request.revision ||
      saved.id !== request.id || saved.username !== request.username) return ctx.response.send(409);
  if (request.mode === 'manual' && saved.paused) {
    ctx.persist.set(key, { ...saved, paused: false });
  }
})();
