# Dockprint deployable web app

This directory holds the runnable Dockprint web app: the provenance flows from
`design/provenance/` extended with the real local fingerprinting client from
`web/src`. The app computes a SHA-256 fingerprint of a selected file in a
dedicated worker, keeps the file bytes in the browser, and never sends them
anywhere.

## Build

From the repository root with Node.js 22 and npm 10 or 11:

```sh
npm ci --prefix web --ignore-scripts --no-audit --no-fund
npm run build:app --prefix web
```

The build writes `web/app/dist/`:

| File | Source |
| --- | --- |
| `index.html`, `preview.js`, `app.css` | `web/app/src/` |
| `styles.css` | `design/provenance/styles.css` |
| `fingerprint.js`, `fingerprint.worker.js` | `web/src/`, bundled with esbuild |

The app loads as ES modules. `fingerprint.js` starts its worker with
`new URL('./fingerprint.worker.js', import.meta.url)`, so the bundle and the
worker must stay in the same directory and be served from the same origin.

## Serve

The app is static. Serve the build directory over HTTP and open it:

```sh
npm run build:app --prefix web
python3 -m http.server 8080 --bind 127.0.0.1 --directory web/app/dist
```

Opening `index.html` from the file system does not work. The app loads a
module worker, which requires an HTTP origin.

## Deploy

The build directory is the deployable artifact. Any static host works, for
example a GitHub Pages job or a QW Pages publication of `web/app/dist`.

Two deployment rules matter:

- Serve `index.html` at the site root so the relative asset paths resolve.
- Keep the site on one origin. The worker script and the page share it, and
  the Content Security Policy blocks every other connection.

## What the app does now

- Selects a local file and computes its real SHA-256 fingerprint with the
  bundled worker. The digest matches `shasum -a 256` byte for byte.
- Shows the fingerprint, the hashing progress and the record history.
- Keeps the registry flows simulated: the wallet, the transactions and the
  registry records are the local sample dataset from the design preview.

The live registry is not wired up yet. The official ME Beta Testnet EVM RPC is
plaintext HTTP, so a page served over HTTPS cannot call it directly. A
same-origin relay is the documented option and stays out of scope for this
change. See [the feasibility evidence][feasibility].

[feasibility]: ../../deployment/me-testnet-feasibility.md
