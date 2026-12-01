# ADR 0003 — Deployable web app and same-origin rules

**Status** Proposed in DOCK-7 for Web and Lead review.

Dockprint needs a reviewable app that a reviewer can open in a browser and
use against a real file, not only a design preview and a protocol document.
This record fixes the shape of that app and the deployment rules it depends
on. [Architecture](0001-provenance-architecture.md) ·
[Protocol v1](0002-registry-protocol-v1.md) ·
[Privacy constraints](../privacy.md)

## Decision

Ship the app as a static build. The app source lives in `web/app/src`, the
build output in `web/app/dist`, and the deployable artifact is the build
output directory.

- The provenance flows and the visual language come from
  `design/provenance`. The deployable app reuses that stylesheet as its base
  sheet and keeps the reviewed element identifiers.
- The fingerprinting client is the reviewed module in `web/src`. The app
  bundles it and its worker with esbuild instead of reimplementing hashing.
- The registry side stays simulated until a deployment and a transport are
  verified. Wallet, transaction and registry behaviors remain the local
  sample dataset, and the UI says so.

## Why not a server-side application now

The registry is a contract on a public chain. A server would add a trusted
hop between the browser and the RPC provider, and the current transport
cannot serve one anyway: the official ME Beta Testnet EVM RPC is plaintext
HTTP, so a page served over HTTPS cannot call it directly. A relay is the
documented option once its own threat model is written, and it must not
silently become part of the file flow. [Feasibility evidence][feasibility]

## Deployment rules

- Serve the build output over HTTP from one origin. The page and the module
  worker share it, and the relative asset paths must resolve.
- Keep the Content Security Policy restrictive. The shipped policy is
  `default-src 'none'; style-src 'self'; script-src 'self'; worker-src
  'self'; connect-src 'none'; form-action 'none'; base-uri 'none'`. Add
  exactly the origins that a verified flow needs, and no more.
- Do not add analytics, session replay, remote error reporting or third-party
  scripts to the app or the wallet flow.

## Consequences

- The app is reviewable as a file: the fingerprint, the bundle and the
  stylesheet can be read before use, and the fingerprinting behavior can be
  checked against the repository test suite.
- A local file can be fingerprinted on any static host, with no account, no
  wallet and no network access after the page loads.
- The registry flows stay unverified against a chain until the transport and
  the deployment are settled. A reviewer sees the simulated behavior, and the
  app does not present it as a chain result.

[feasibility]: ../deployment/me-testnet-feasibility.md
