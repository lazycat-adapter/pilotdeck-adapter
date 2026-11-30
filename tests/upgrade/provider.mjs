// Disposable OIDC issuer and HTTPS ingress on an internal Docker network.
import https from 'node:https';
import http from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const issuer = 'https://idp.test:4443';
const origin = 'https://pilotdeck.test:4443';
const callback = origin + '/api/auth/oidc/callback';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = { ...publicKey.export({ format: 'jwk' }), alg: 'RS256', use: 'sig', kid: 'upgrade-test' };
const codes = new Map();
const tokens = new Map();
const random = () => randomBytes(32).toString('base64url');
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const credentials = process.env;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function claims(subject) {
  // Both collision cases deliberately reuse a known account's identifying text.
  if (subject === 'unknown-native-match') {
    return { sub: subject, name: 'fixture-native', preferred_username: 'fixture-native',
      email: 'native@example.test', email_verified: true };
  }
  return { sub: subject, name: 'Upgrade User', preferred_username: 'upgrade-user',
    email: 'upgrade@example.test', email_verified: true };
}

async function provider(req, res) {
  if (req.headers.host === new URL(origin).host) {
    const upstream = http.request({ host: 'app', port: 3001, method: req.method,
      path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, result => {
      res.writeHead(result.statusCode, result.headers);
      result.pipe(res);
    });
    upstream.on('error', () => send(res, 503, { error: 'app unavailable' }));
    req.pipe(upstream);
    return;
  }
  const url = new URL(req.url, issuer);
  if (url.pathname === '/model/v1/chat/completions' && req.method === 'POST') {
    if (req.headers.authorization !== 'Bearer ' + credentials.MODEL_KEY) return send(res, 401, { error: 'unauthorized' });
    return send(res, 200, { id: 'fixture-completion', object: 'chat.completion', model: 'chat',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Test response' }, finish_reason: 'stop' }] });
  }
  if (url.pathname === '/.well-known/openid-configuration') {
    return send(res, 200, {
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      userinfo_endpoint: issuer + '/userinfo', jwks_uri: issuer + '/jwks',
      response_types_supported: ['code'], subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    });
  }
  if (url.pathname === '/jwks') return send(res, 200, { keys: [publicJwk] });
  if (url.pathname === '/authorize') {
    const params = url.searchParams;
    if (params.get('client_id') !== 'upgrade-client' || params.get('redirect_uri') !== callback ||
        params.get('response_type') !== 'code' || !params.get('state')) {
      return send(res, 400, { error: 'invalid_request' });
    }
    const challenge = params.get('code_challenge');
    if (challenge && params.get('code_challenge_method') !== 'S256') {
      return send(res, 400, { error: 'invalid_challenge' });
    }
    const code = random();
    codes.set(code, { sub: req.headers['x-fixture-sub'] || 'old-sub', nonce: params.get('nonce'),
      audience: req.headers['x-fixture-audience'] || 'upgrade-client', challenge });
    const target = new URL(callback);
    target.searchParams.set('code', code);
    target.searchParams.set('state', params.get('state'));
    res.writeHead(302, { Location: target.href }).end();
    return;
  }
  if (url.pathname === '/token' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const params = new URLSearchParams(body);
    const record = codes.get(params.get('code'));
    codes.delete(params.get('code'));
    const basic = 'Basic ' + Buffer.from('upgrade-client:' + credentials.IDP_SECRET).toString('base64');
    const clientOk = req.headers.authorization === basic ||
      (params.get('client_id') === 'upgrade-client' && params.get('client_secret') === credentials.IDP_SECRET);
    if (!clientOk || !record || params.get('grant_type') !== 'authorization_code' ||
        params.get('redirect_uri') !== callback ||
        (record.challenge && createHash('sha256').update(params.get('code_verifier') || '').digest('base64url') !== record.challenge)) {
      return send(res, 400, { error: 'invalid_grant' });
    }
    const now = Math.floor(Date.now() / 1000);
    const header = encoded({ alg: 'RS256', kid: publicJwk.kid, typ: 'JWT' });
    const payload = encoded({ ...claims(record.sub), aud: record.audience, iss: issuer, iat: now,
      exp: now + 120, nonce: record.nonce });
    const data = header + '.' + payload;
    const token = random();
    tokens.set(token, record.sub);
    return send(res, 200, { access_token: token, token_type: 'Bearer', expires_in: 120,
      id_token: data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url') });
  }
  if (url.pathname === '/userinfo') {
    const sub = tokens.get(req.headers.authorization?.replace(/^Bearer /, ''));
    return sub ? send(res, 200, claims(sub)) : send(res, 401, { error: 'invalid_token' });
  }
  send(res, 404, { error: 'not_found' });
}

https.createServer({ key: readFileSync('/ssl/key.pem'), cert: readFileSync('/ssl/cert.pem') },
  (req, res) => provider(req, res).catch(() => send(res, 500, { error: 'fixture_failed' }))).listen(4443);
