import express from 'express';
import bcrypt from 'bcrypt';
import * as oidc from 'openid-client';
import { fileURLToPath } from 'node:url';
import { db, userDb } from '../database/db.js';
import { generateToken, authenticateToken } from '../middleware/auth.js';
import { requestLimiters } from '../middleware/rateLimits.js';
import { DISABLE_LOCAL_AUTH, IS_PLATFORM } from '../constants/config.js';
import { findLegacyUser, hasLegacyUsers, enablePassword } from './users.mjs';
import { Tickets, TICKET_TTL } from './tickets.mjs';

const router = express.Router();
const tickets = new Tickets();
const path = '/api/auth/oidc';
const issuer = process.env.PILOTDECK_OIDC_ISSUER_URI;
const redirect = process.env.PILOTDECK_OIDC_REDIRECT_URI;
const clientId = process.env.PILOTDECK_OIDC_CLIENT_ID;
const secret = process.env.PILOTDECK_OIDC_CLIENT_SECRET;
const configured = !DISABLE_LOCAL_AUTH && !IS_PLATFORM && issuer && redirect && clientId && secret;
const file = name => fileURLToPath(new URL(name, import.meta.url));
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
const cookieName = phase => `__Host-pd-oidc-${phase}`;

function cookie(req, phase) {
  const prefix = cookieName(phase) + '=';
  const values = (req.headers.cookie || '').split(';').map(piece => piece.trim()).filter(piece => piece.startsWith(prefix));
  return values.length === 1 ? values[0].slice(prefix.length) : undefined;
}

function give(req, res, phase, value) {
  tickets.take(phase, cookie(req, phase));
  res.cookie(cookieName(phase), tickets.issue(phase, value), { ...cookieOptions, maxAge: TICKET_TTL });
}

function take(req, res, phase) {
  res.clearCookie(cookieName(phase), cookieOptions);
  return tickets.take(phase, cookie(req, phase));
}

function sameOriginJson(req, res, next) {
  if (req.get('origin') === new URL(redirect).origin && req.is('application/json')) return next();
  return res.sendStatus(403);
}

let configuration;
async function provider() {
  if (!configuration) {
    const callback = new URL(redirect);
    if (callback.protocol !== 'https:' || callback.pathname !== path + '/callback' || callback.search || callback.hash) {
      throw new Error('Invalid configured callback');
    }
    configuration = oidc.discovery(new URL(issuer), clientId, secret, oidc.ClientSecretPost(secret),
      { execute: [oidc.enableNonRepudiationChecks], timeout: 10 }).catch(error => {
        configuration = undefined;
        throw error;
      });
  }
  return configuration;
}

router.use((req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
  next();
});

router.get('/link.js', (req, res) => {
  if (configured && hasLegacyUsers(db, issuer)) return res.sendFile(file('link.js'), { cacheControl: false });
  return res.type('application/javascript').send('');
});

router.use((req, res, next) => {
  if (!configured) return res.sendStatus(404);
  next();
});

router.get('/login', requestLimiters.auth, async (req, res) => {
  if (!hasLegacyUsers(db, issuer)) return res.sendStatus(403);
  try {
    const config = await provider();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(config, {
      scope: 'openid', response_type: 'code', redirect_uri: redirect, state, nonce,
      code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier)
    });
    give(req, res, 'login', { state, nonce, verifier });
    return res.redirect(302, url.href);
  } catch {
    return res.status(503).send('暂时无法连接懒猫登录服务。请稍后从 PilotDeck 登录页面重试。');
  }
});

router.get('/callback', requestLimiters.auth, async (req, res) => {
  const transaction = take(req, res, 'login');
  if (!transaction) return res.sendStatus(403);
  try {
    const callback = new URL(redirect);
    callback.search = new URL(req.originalUrl, callback.origin).search;
    const config = await provider();
    const tokens = await oidc.authorizationCodeGrant(config, callback, {
      expectedState: transaction.state, expectedNonce: transaction.nonce, pkceCodeVerifier: transaction.verifier
    });
    const claims = tokens.claims();
    const user = claims?.iss === issuer && findLegacyUser(db, issuer, claims.sub);
    if (!user) return res.status(403).send('该懒猫身份未关联此实例中的旧账户。请返回登录页面使用原有账号。');
    give(req, res, 'session', { issuer, subject: claims.sub, id: user.id });
    return res.redirect(303, path + '/finish');
  } catch {
    return res.status(403).send('懒猫身份验证失败。请从 PilotDeck 登录页面重新开始。');
  }
});

router.get('/finish', (req, res) => {
  if (!tickets.read('session', cookie(req, 'session'))) return res.sendStatus(403);
  res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  return res.sendFile(file('finish.html'), { cacheControl: false });
});

for (const asset of ['finish.js', 'finish.css']) {
  router.get('/' + asset, (req, res) => res.sendFile(file(asset), { cacheControl: false }));
}

router.post('/session', requestLimiters.auth, sameOriginJson, (req, res) => {
  const verified = take(req, res, 'session');
  const user = verified && findLegacyUser(db, verified.issuer, verified.subject);
  if (!user || user.id !== verified.id) return res.sendStatus(403);
  if (user.canEnroll) give(req, res, 'enroll', verified);
  userDb.updateLastLogin(user.id);
  return res.json({ user: { id: user.id, username: user.username }, token: generateToken(user), canEnroll: user.canEnroll });
});

router.post('/password', requestLimiters.auth, sameOriginJson, (req, res, next) => {
  // Only accept the Bearer flow on the upstream middleware, excluding its query-token alternatives.
  if (!/^Bearer [^\s]+$/.test(req.get('authorization') || '')) return res.sendStatus(401);
  return authenticateToken(req, res, next);
}, async (req, res) => {
  const proof = tickets.read('enroll', cookie(req, 'enroll'));
  if (!proof || proof.id !== req.user.id) return res.sendStatus(403);
  const password = req.body?.password;
  if (typeof password !== 'string' || password.length < 6 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: '密码至少需要 6 个字符，UTF-8 编码后最多 72 字节。' });
  }
  try {
    take(req, res, 'enroll');
    const hash = await bcrypt.hash(password, 12);
    if (!enablePassword(db, req.user.id, proof.issuer, proof.subject, hash)) {
      return res.sendStatus(409);
    }
    return res.json({ success: true });
  } catch {
    return res.sendStatus(500);
  }
});

export default router;
