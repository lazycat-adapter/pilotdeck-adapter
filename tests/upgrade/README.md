# Store upgrade acceptance

Run `scripts/test-upgrade.sh IMAGE` from the repository root with Docker, OpenSSL, curl and coreutils installed. The candidate image must already be loaded into the local Docker daemon. The script downloads and verifies the public 0.1.0 LPK. `PILOTDECK_STORE_LPK=/path/to/store.lpk` selects a previously downloaded copy with the same checksum.

The gate prefers the pinned store image, using the local copy or pulling its exact digest. The store creates its own accounts, tokens and project registration. Its transcript writer produces a General conversation that the gate lists and reads through the web API. A local HTTPS service supplies OIDC discovery, signed tokens and the synthetic model connection. All test containers use a private Docker network with no published ports.

An explicit registry authentication or authorization error switches the gate to the recorded synthetic baseline. Other pull failures fail the run. To exercise recorded mode directly, use `scripts/test-upgrade.sh --recorded IMAGE`. Both modes exercise migration, OIDC and native login, password enrollment, the original workspace, General history, restart, the untouched store model placeholder, and fresh native setup.

The recording contains a vacuumed copy of the generated SQLite database with two synthetic users. Password hashes are removed before export and all other application tables are emptied. The fixture also carries the workspace file, registration marker, General transcript, the original model placeholder, and the configured local model settings with the key removed. Replay creates new passwords and model credentials and signs the recorded user-ID claims with a fresh JWT key. The live path checks the sessions issued by the original store application.

To regenerate from a host with access to the pinned image, run these commands from the repository root.

```sh
scripts/test-upgrade.sh --capture tests/upgrade/recorded-store.json
(cd tests/upgrade && sha256sum recorded-store.json > recorded-store.sha256)
```

Each capture generates new fixture content and timestamps. The checksum pins the reviewed recording. Replay verifies that checksum, the recorded package and image identity, the database hash and account fields, and the transcript and workspace data.
