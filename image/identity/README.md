# PilotDeck legacy OIDC sign-in

The image installs this directory under `/app/ui/server/identity`. Run `npm ci --omit=dev --ignore-scripts` there, then `node install.mjs /app` against the pinned upstream release. The installer adds the OIDC router and a recovery link on the native login form. It also prevents native login with the synthetic placeholder hashes created by the historical OIDC implementation.

The router uses the installation's existing `PILOTDECK_OIDC_ISSUER_URI`, `PILOTDECK_OIDC_CLIENT_ID`, `PILOTDECK_OIDC_CLIENT_SECRET` and `PILOTDECK_OIDC_REDIRECT_URI`. The issuer must provide HTTPS OpenID Connect discovery, a signed ID token, a JWKS endpoint, the authorization code flow with PKCE S256, and client secret POST authentication. The configured HTTPS callback path remains `/api/auth/oidc/callback`.

## Browser flow

| Route under `/api/auth/oidc` | Interface |
| --- | --- |
| `GET /login` | Starts OIDC sign-in when the database contains active legacy identities for the configured issuer. Sets a browser transaction cookie and redirects to the provider. |
| `GET /callback?code=…&state=…` | Consumes that cookie and validates the provider response. A signed ID token with matching issuer, subject, audience and nonce is required. An exact, unique active database match receives a handoff cookie and a 303 redirect to `/finish`. |
| `GET /finish` | Serves the browser completion page to the holder of a handoff cookie. |
| `POST /session` | Takes an empty JSON object and consumes the handoff cookie. Returns `{ user: { id, username }, token, canEnroll }` using the upstream JWT generator. Eligible users receive a one-time enrollment cookie. |
| `POST /password` | Requires the enrollment cookie and an upstream `Authorization: Bearer` token for the same user ID. Takes `{ password }` and returns `{ success: true }`. Accepts at least six characters and at most 72 UTF-8 bytes. |

Both POST routes require `Content-Type: application/json` and an `Origin` matching the configured redirect origin. Browser cookies are opaque 256-bit handles with the `__Host-` prefix, Secure, HttpOnly and SameSite=Lax. The server stores pending transactions in memory for five minutes. Restarting the process requires starting a new sign-in. The completion page stores the returned app JWT using the native `auth-token` localStorage key.

## Database behavior

The historical `users.oidc_issuer` and `users.oidc_sub` must match the signed identity exactly. Accounts with missing or ambiguous identity bindings require independent recovery. Native registration and ordinary local-account login retain upstream behavior. The compatibility router never creates a user or derives an account binding from a display name or email address.

The first explicit enrollment adds `users.lazycat_password_enrolled` and updates the matched user's bcrypt hash and enrollment flag in one SQLite transaction. Subsequent OIDC sessions continue to use that user ID. This route only performs initial enrollment. The old user ID, username and dependent workspace rows remain in place.

Run `npm test` with Node 22.13+ for the upgrade schema, installer and single-use ticket regressions. The adapter-level suite also runs an actual legacy release and an HTTPS OIDC fixture.
