# Dockprint registry contract

[`DockprintRegistryV1`][contract] implements the [v1 registry protocol][protocol].
Compile with Solidity 0.8.30 targeting Paris, following the conservative
baseline identified in the [ME Network feasibility evidence][feasibility].
The bytecode is exercised in a local Paris EVM. Live runtime compatibility
still requires a separately authorized testnet check.

## Storage and access control

- Each digest maps to records keyed by publisher. An explicit status
  distinguishes missing records from active and revoked records. The
  registration and revocation metadata fit in two storage slots per record.
- Registration takes the publisher from `msg.sender`. Revocation checks that
  the caller matches the supplied publisher before reading the record. The
  caller can revoke only an active record. There is no administrator role.
- Revocation updates status and revocation metadata while retaining the
  original fields and both lifecycle events. The stored block numbers let a
  reader locate the events. Each publisher enters the digest's enumeration
  only on first registration and stays in registration order.
- Publisher reads visit at most 100 entries per call. Offsets at or beyond
  the array length return an empty page and the full count.

## Reproduce locally

From the repository root, with Node.js 22 and npm 10 or 11, run:

```sh
npm ci --prefix contracts --ignore-scripts --no-audit --no-fund
npm test --prefix contracts
```

The suite compiles the contract, compares the generated ABI with the protocol
ABI, and exercises the creation and runtime bytecode in memory. It checks
registration, duplicate and malformed calls, revoke authorization, history,
and page boundaries using synthetic digests and addresses.

[contract]: DockprintRegistryV1.sol
[protocol]: ../docs/adr/0002-registry-protocol-v1.md
[feasibility]: ../deployment/me-testnet-feasibility.md
