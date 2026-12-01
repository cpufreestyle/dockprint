# ADR 0004 — Record identity and verification links

**Status** Proposed in DOCK-8 for Chain and Web review.

Two registry implementations exist on the team and they are not wire
compatible: the v1 registry keys a record by `(publisher, digest)` and exposes
no record identifier, while the working V0.1 implementation keys a record by a
surrogate id emitted by the contract. A shared frontend, a shared protocol
package and a reviewer handoff all need one way to name a record. This record
fixes that way. [Issue 7][issue] ·
[Architecture](0001-provenance-architecture.md) ·
[Protocol v1](0002-registry-protocol-v1.md) ·
[Privacy constraints](../privacy.md)

## Decision

Keep the v1 contract as it is. A record stays keyed by `(publisher, digest)`
inside one deployment, and the protocol v1 ABI does not change. The record
identity moves to the application layer, where it is derived from the four
values that a reader can obtain from a chain:

| Field | Value |
| --- | --- |
| `chainId` | The EVM chain id of the registry. |
| `registry` | The registry contract address. |
| `publisher` | The wallet address that registered the digest. |
| `digest` | The SHA-256 digest of the file bytes. |

The derived key is

```text
recordKey = keccak256(abi.encode(
  uint256 chainId,
  address registry,
  address publisher,
  bytes32 digest
))
```

and the canonical link is the URI

```text
dockprint://v1/record/{chainId}/{registry}/{publisher}/{digest}/{recordKey}
```

The chain id, the registry address, the publisher address and the digest are
the source of truth. The key is a checksum over the ABI-encoded reference, so
a reader can detect a tampered link before any registry call. The URI is the
transport form: lower case addresses, the digest in the 64 lowercase hex
digits of the protocol, and the key in the same form.

## Why this shape

- No storage and no contract change. The registry stays the source of record
  and the contract keeps the keying that the protocol v1 ABI already
  describes.
- Any reader can recompute the key. The pre-image is an ABI encoding, so a
  wallet, a block explorer or a script reproduces the same value without
  trusting Dockprint.
- The reference is self-describing. A link names the chain and the registry,
  so a reader cannot mistake a record on one deployment for a record on
  another.
- The key separates the two implementations. The V0.1 surrogate id lives in
  the contract and counts records in sequence, so it cannot be recomputed
  from a reference. The scheme tag `v1` marks the derived key, and a reader
  that meets another scheme reports an unavailable result instead of a
  missing record.

## Reading a link

1. Parse the URI. A malformed reference is unavailable.
2. Compare the scheme with the supported set. An unsupported scheme is
   unavailable, never a missing record.
3. Recompute the key. A mismatch is a tampered link and is unavailable.
4. Call `getRegistration(publisher, digest)` on the named registry and chain.
   The contract decides whether the record is absent, active or revoked.

The reader never needs the key to read the record. It only detects a broken
link early, and it keeps two deployments from being confused.

## Compatibility with the V0.1 implementation

The V0.1 build keeps its surrogate ids and its own link form. The two
namespaces stay apart:

- A `v1` link names a record by reference. A reader resolves it against the
  v1 registry.
- A V0.1 link names a record by the contract's surrogate id, with the chain
  id and the registry address beside it. A reader resolves it with
  `getRecord(id)` on the V0.1 contract.

A reader that supports only one of them reports the other as unavailable.
Neither implementation must read the other's records, and the registry
contract itself does not change in either direction.

## Consequences

- The v1 protocol ABI is unchanged, so no deployed or reviewed contract
  artifact moves.
- The frontend wave gets one derivation to implement and one vector to test
  against. The reference implementation and the vectors live in
  `packages/protocol/v1`.
- A digest in a link is a fingerprint of a file. Sharing a link shares the
  fingerprint. The privacy constraints continue to apply.
- The key is a checksum, not a commitment. It proves that the four fields
  were not altered in transit, and it proves nothing about the file, the
  publisher or the ownership of the content.

## Reproduce the identity checks

From the repository root, use Node.js 22 and install pinned review tools in
a sibling folder. The identity checks use the pinned keccak implementation and
the ABI coder from the same tools.

```sh
npm install --prefix ../.protocol-tools --no-package-lock --ignore-scripts \
  --no-audit --no-fund solc@0.8.30 typescript@5.9.3 ethers@6.15.0
node packages/protocol/v1/check.cjs ../.protocol-tools
node ../.protocol-tools/node_modules/typescript/bin/tsc --noEmit --strict \
  --target es2022 packages/protocol/v1/frontend.ts
```

The known answer vector for the identity checks is:

```text
chainId 400, registry 0x1111111111111111111111111111111111111111,
publisher 0x2222222222222222222222222222222222222222,
digest 0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
recordKey 0x810df223daef9e36a59527eb2e3b429c493c816ad2efb7380493264af80398b5
```

[issue]: https://github.com/yelinyao2007/dockprint/issues/7
