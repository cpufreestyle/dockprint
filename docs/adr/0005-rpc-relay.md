# ADR 0005 — Same-origin read-only RPC relay

**Status** Proposed in DOCK-10 for Lead and Web review.

The verification reader reads the registry through the page origin. The
reader resolves `deployment.rpcPath` against `location.origin`, so the page
must be able to reach a JSON-RPC endpoint on its own origin. The published ME
Beta Testnet EVM endpoint is plaintext HTTP, so an HTTPS page cannot call it
directly, and the browser blocks the mixed content. The wallet path covers the
writes only: it talks to an injected provider and never serves a read for a
reader without a wallet.

This record fixes the transport that sits between the page and the chain.
[Feasibility evidence][feasibility] ·
[Deployable web app](0003-deployable-web-app.md) ·
[Privacy constraints](../privacy.md)

## Decision

Serve the app and the registry reads from one origin. A small Node service
serves the built app and answers one endpoint, `POST` on the configured path,
by forwarding JSON-RPC calls to the documented upstream. The service accepts
read-only calls only.

The path defaults to `/rpc` and is configurable with `RPC_PATH`, so it can
match the `rpcPath` of the build-time deployment configuration. The upstream
address is configuration too: it defaults to the endpoint in the feasibility
evidence and can be replaced with `RPC_URL`.

## What the relay may forward

The allowlist holds the reads a registry lookup needs: `eth_chainId`,
`eth_blockNumber`, `eth_call`, `eth_getCode`, `eth_getLogs`,
`eth_getBlockByNumber`, `eth_getBlockByHash`, `eth_getTransactionByHash`,
`eth_getTransactionReceipt`, `eth_getBalance` and `eth_gasPrice`. A request
whose method is not on the list is refused before it reaches the upstream, and
a batch is refused as a whole when any of its calls is not allowed. There is no
write path, and no configuration turns one on.

## Threat model

The relay sits between the browser and a public RPC endpoint.

| Property | Decision |
| --- | --- |
| Sees file bytes | Never. The browser hashes locally and sends a digest. |
| Sees signing keys | Never. The relay has no key material and no signing path. |
| Sees a digest | Yes. A verification call carries the digest of the selected file. |
| Sees client addresses | Yes, like any web service. The upstream sees them too. |
| Keeps a request | No. The body is forwarded and discarded, and nothing is logged. |
| Can write to the chain | No. The allowlist has no write method. |
| Can lie about the chain | It could answer its own caller wrongly. The registry contract stays the source of record, and the reader verifies the deployment before it trusts a read. |

The relay is a transport, not an authority. A reader that cannot verify the
deployment treats the result as unavailable.

## Rules

- Forward the request body unchanged, so the digest and the call data reach
  the upstream exactly as the caller wrote them.
- Cap the request body and the upstream timeout, and answer a failed upstream
  with an unavailable result. Never answer a transport failure as a missing
  record.
- Serve the static app from a fixed root and refuse paths that leave it.
- Log nothing about the request body.

## Consequences

- The deployment becomes a Node service instead of a static directory. The
  build output stays the same, and the service serves it.
- The reader keeps its current shape: the page calls its own origin, and the
  Content Security Policy needs no third-party origin.
- The relay is one more component between the reader and the chain. A reader
  that wants no intermediary can point the upstream at an HTTPS endpoint once
  one is published, by changing `RPC_URL`.
- The relay does not create the registry. A deployment still needs a signed
  deployment and a verified address, which is the open work in issue 8.

## Verification

The relay tests cover the allowlist, the code read, the configurable path, the
refusal of a mixed batch, the request size limit, the unavailable answer for a
failed upstream, the static serving and the path containment. The probe
exercises the same relay against the documented endpoint with read-only calls.

```sh
node --test web/relay/test/relay.test.mjs
node web/relay/probe.mjs
```

[feasibility]: ../deployment/me-testnet-feasibility.md
