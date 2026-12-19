# Reproducing the Antigravity UX E2E matrix (T1089)

The matrix (`tests/antigravity-ux/e2e-matrix.mjs`) exercises the UX modules of the Antigravity branch (PR 405) against real Auth, Firestore and Storage emulators with synthetic data. It needs the UX modules on the checked-out tree, so on a tree without them it cannot pass. Measured on PR 405's tree: 26 PASS, 0 FAIL, 1 NOT_SUPPORTED_BY_SECURITY_CONTRACT (anonymous photo upload, forbidden by `storage.rules`). This is emulator evidence, not authenticated production acceptance.

## Requirements
- `firebase-tools` (with Java), Chromium installed for Playwright (`%LOCALAPPDATA%\ms-playwright`), `playwright-core`, and `axe-core` (installed in an isolated tools directory: `npm install axe-core@4.10.2` there, never in the repo).
- Environment: `VDSEN_UX_TOOLS_DIR` (directory whose `node_modules` holds `axe-core` and `playwright-core`), `VDSEN_UX_ARTIFACTS_DIR`, `NODE_PATH` when `firebase-tools` lives outside the repo.
- `firebase-ux.json` is not versioned. Create it next to `firestore.rules`/`storage.rules`:

```json
{ "firestore": { "rules": "firestore.rules" }, "storage": { "rules": "storage.rules" },
  "emulators": { "auth": { "host": "127.0.0.1", "port": 9179 }, "firestore": { "host": "127.0.0.1", "port": 8979 },
    "storage": { "host": "127.0.0.1", "port": 9279 }, "ui": { "enabled": false }, "singleProjectMode": true } }
```

## Run (PowerShell, foreground)
```powershell
node <firebase-tools>/lib/bin/firebase.js emulators:exec --only "auth,firestore,storage" --config firebase-ux.json --project demo-vdsen-ux-t969 "node tests/antigravity-ux/e2e-matrix.mjs"
```

## Platform notes
- `Start-Process -ArgumentList` with a command containing spaces exits silently with empty output on Windows: run it in the foreground (or through a wrapper script).
- The emulator hub binds 9150, which the `e2e-client-chain` family also hard-codes: never run both at once (see `docs/PROCESS_HYGIENE.md` and `scripts/dev/e2e-ports.cjs`).
- In Git Bash `tar` mis-reads Windows paths and 2 unit tests fail for that reason alone: run the suite in PowerShell.
