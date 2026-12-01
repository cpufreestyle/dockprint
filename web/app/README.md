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
| `registration.js` | Registration and history UI, shared wallet client, and the v1 ABI |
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
Sample verification and sample record history use demonstration records.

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

## Register a fingerprint

Before registration, the app shows the locally computed fingerprint, the
publisher address from an injected [EIP-1193 wallet][eip1193], and the target
network. After the publisher chooses to register, the wallet request contains
the digest as calldata and includes standard transaction metadata.

### Configure registration after deployment verification

The default build leaves signing disabled. Once DOCK-11 supplies verified
deployment evidence and the integration team confirms the wallet transport,
set `DOCKPRINT_REGISTRY_DEPLOYMENT_FILE` to a JSON file with these public fields
before running the build again.

| JSON field | Required value |
| --- | --- |
| `chainId` | `"0x190"` for ME Network Beta Testnet |
| `address` | Verified contract address as a 20-byte hexadecimal string |
| `codeHash` | Verified Keccak-256 hash of the deployed runtime bytecode as a 32-byte hexadecimal string |
| `confirmations` | Verified confirmation threshold as a positive integer, including the receipt block |

Keep the build input with the deployment evidence. The app checks the wallet
chain, runtime bytecode and protocol version before requesting a write. It
confirms only when the receipt is canonical at the configured threshold and
contains the matching `Registered` event. It displays a submitted transaction
hash as text. An unresolved write stays disabled in the current tab. Use
**Check transaction status** for a known hash or inspect wallet activity if
the wallet returned no hash. Receipt tracking is in memory for the current tab.

Meta Earth's [official EVM SDK documentation][official-sdk], accessed
2026-12-01, lists chain ID `400` and a plaintext HTTP EVM endpoint.
[DOCK-2][feasibility] records the read-only probe that returned `0x190`.
Registration makes its calls through the injected wallet and works with the
default `connect-src 'none'` policy. Live wallet compatibility and transaction
receipts await the verified deployment.

## Inspect history and revoke a registration

Enter a SHA-256 fingerprint in **History**, select a publisher address in a
verification result, or follow the history link after registration. History
shows the publisher, status, and stored registration and revocation activity at
the selected registry snapshot. It includes transaction and block hashes
when the canonical event logs agree with the stored record.

The read-only RPC also needs `eth_getLogs` filtered by block hash, registry
address, and indexed topics. If the event evidence is unavailable or
inconsistent, the page keeps the stored activity and the snapshot status
visible. Confirm this RPC support when integrating a verified testnet registry.

Revocation requires the read-only and wallet configurations to agree on chain,
registry address, and runtime bytecode hash. The active record’s publisher can
review the fingerprint, publisher address and network, then confirm the
transaction in their wallet. The client checks the current wallet and
simulates the revocation before signing. An already-revoked record stays in
history and cannot prompt another write.

While a revocation is unresolved, Dockprint keeps it disabled for that record
in the current tab. Check the transaction by hash or refresh the record to
reconcile a finalized revocation. A canonical wallet receipt can confirm
before the read-only snapshot catches up. The page shows both observations
and keeps the original registration visible.

### Test wallet flows

Run registration, history, and revocation with a synthetic wallet, receipts,
and loopback RPC in Chromium.

```sh
npm exec --prefix web -- playwright install chromium
npm run test:registration --prefix web
```

[feasibility]: ../../deployment/me-testnet-feasibility.md
[eip1193]: https://eips.ethereum.org/EIPS/eip-1193
[official-sdk]: https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract
