# Dockprint deployable web app

This directory holds the runnable Dockprint web app: the provenance flows from
`design/provenance/` extended with the real local fingerprinting client from
`web/src`. The app computes a SHA-256 fingerprint of a selected file in a
dedicated worker and keeps the file bytes in the browser.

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
| `registry-lookup.js` | `web/src/registry-lookup.ts` and the v1 ABI, bundled with esbuild |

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
- Keep the site on one origin. The worker script and the page share it.
  The default build blocks network connections with Content Security Policy.
  A build configured for verification permits connections to its own origin.

## Verify a local video

File selection and hashing work offline after the worker loads. An optional
expected fingerprint is compared on-device. A mismatch stops the lookup.
Select **Verify video** to look up the digest with the configured provider.
The app sends the digest as ABI calldata. File bytes, names, paths and
metadata stay on the device.

Results show each publisher and its active or revoked status. The app can
report absence only after a complete read at a canonical snapshot. An
unavailable or incomplete read leaves the local digest visible for retry.
Sample verification, wallet writes and the history screen use demonstration
records.

### Configure a verified deployment

For an integration build, set `DOCKPRINT_VERIFICATION_DEPLOYMENT` to a JSON
object before running `npm run build:app --prefix web`:

| Field | Value |
| --- | --- |
| `rpcPath` | Root-relative path to a same-origin EVM JSON-RPC endpoint |
| `chainId` | Verified chain ID as a canonical lowercase hex quantity |
| `address` | Verified registry address |
| `codeHash` | Keccak-256 of the verified deployed runtime bytecode, as a `0x`-prefixed 32-byte hex value |
| `blockTag` | `safe` or `finalized`, as required by the deployment's confirmation policy |

Use an endpoint that supports the configured block tag and EIP-1898 canonical
block-hash parameters for `eth_getCode` and `eth_call`. The app checks chain ID,
runtime bytecode, protocol version and snapshot consistency. The lookup has a
15-second deadline. Unconfigured builds show **Registry result unknown** for
real files.

The repository ships no deployment configuration. Live ME Beta Testnet
verification requires a verified deployment and a browser-compatible
same-origin endpoint. See the [testnet feasibility evidence][feasibility].

### Test

Run `npm test --prefix web` after installing Playwright Chromium as described in
`web/README.md`. The app test uses a loopback JSON-RPC fixture and synthetic
files to exercise the built page and inspect its requests.

[feasibility]: ../../deployment/me-testnet-feasibility.md
