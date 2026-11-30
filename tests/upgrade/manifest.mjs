// The pinned old image supplies the same YAML parser on every CI host.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { parse } = createRequire('/app/package.json')('yaml');

const manifest = parse(readFileSync('/manifest.yml', 'utf8'));
const service = manifest.services.pilotdeck;
const home = '/lzcapp/var/PilotDeck';
const issuer = 'https://idp.test:4443';
const legacy = process.argv[2] === 'baseline';
const entries = service.environment.map(line => {
  const split = line.indexOf('=');
  assert.ok(split > 0 && !line.includes('\n'), 'Invalid service environment entry');
  return [line.slice(0, split), line.slice(split + 1)];
});
const env = new Map(entries);
assert.equal(env.size, entries.length, 'Duplicate service environment variable');
assert.equal(manifest.application.oidc_redirect_path, '/api/auth/oidc/callback');
assert.ok(service.binds.includes(home + ':' + home), 'App state bind must use the original path');

const state = legacy ? home : home + '/.pilotdeck-state';
const expected = {
  PILOT_HOME: state, WORKSPACES_ROOT: home, DATABASE_PATH: state + '/auth.db',
  JWT_SECRET: '{{ stable_secret "pilotdeck_jwt_secret" }}', PILOTDECK_DISABLE_LOCAL_AUTH: '0',
  PILOTDECK_OIDC_CLIENT_ID: '${LAZYCAT_AUTH_OIDC_CLIENT_ID}',
  PILOTDECK_OIDC_CLIENT_SECRET: '${LAZYCAT_AUTH_OIDC_CLIENT_SECRET}',
  PILOTDECK_OIDC_ISSUER_URI: '${LAZYCAT_AUTH_OIDC_ISSUER_URI}',
  PILOTDECK_OIDC_REDIRECT_URI: 'https://${LAZYCAT_APP_DOMAIN}/api/auth/oidc/callback',
};
for (const [name, value] of Object.entries(expected)) {
  assert.equal(env.get(name), value, 'Unexpected manifest setting for ' + name);
}

const replacements = new Map([
  [expected.JWT_SECRET, process.env.JWT_SECRET],
  ['${LAZYCAT_AUTH_OIDC_CLIENT_ID}', 'upgrade-client'],
  ['${LAZYCAT_AUTH_OIDC_CLIENT_SECRET}', process.env.IDP_SECRET],
  ['${LAZYCAT_AUTH_OIDC_ISSUER_URI}', issuer],
  ['${LAZYCAT_AUTH_OIDC_AUTH_URI}', issuer + '/authorize'],
  ['${LAZYCAT_AUTH_OIDC_TOKEN_URI}', issuer + '/token'],
  ['${LAZYCAT_AUTH_OIDC_USERINFO_URI}', issuer + '/userinfo'],
  [expected.PILOTDECK_OIDC_REDIRECT_URI, 'https://pilotdeck.test:4443/api/auth/oidc/callback'],
]);
if (legacy) {
  // Preserve the stock bootstrap behavior with per-run synthetic credentials.
  assert.ok(env.has('PILOTDECK_LOCAL_ADMIN_PASSWORD'));
  env.set('PILOTDECK_LOCAL_ADMIN_USERNAME', 'fixture-native');
  env.set('PILOTDECK_LOCAL_ADMIN_PASSWORD', process.env.NATIVE_PASSWORD);
  env.set('PILOTDECK_LOCAL_ADMIN_EMAIL', 'native@example.test');
}
for (const [name, value] of env) {
  const rendered = replacements.get(value) ?? value;
  assert.ok(!/\$\{|\{\{/.test(rendered), 'Unresolved fixture template for ' + name);
  process.stdout.write(name + '=' + rendered + '\n');
}
