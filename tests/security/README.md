# DOCK-10 independent registry security review

The review covers `contracts/DockprintRegistryV1.sol` and the
[v1 registry protocol][protocol]. The contract source at QA base
`2bf1ae2a0d8ebafe2f876e7dc05b201cc1deca75`
matches the implementation accepted in [DOCK-5's PR][contract-pr] at
`44db68eee5dcd69aaccd6838cb4733fc58913980`. The source Git blob is
`5ac9b12f75a9ca2a5a9ebf078873b1783a7405eb`.

## Threat model and checks

The caller controls its account, digests, destination publisher in revoke
calls, and ABI input. The registry must confine each write to the immediate
caller's publisher record. Public reads must retain enough information to
reconstruct each digest's publisher history after revocation.

| Threat or invariant | Evidence |
| --- | --- |
| A different caller attempts to revoke a publisher's record. | QA checks the absent, active, and revoked cases. It also checks sender binding when the transaction origin and immediate caller differ. |
| A duplicate registration or repeated revocation changes state. | The reference model verifies exact custom errors, no logs on reverts, and unchanged records and publisher order after rejected calls. |
| Malformed calldata or invalid page limits change history. | QA checks every strict byte prefix of both write calls and three invalid limit boundaries against populated history. The contract suite also covers noncanonical address padding and nonpayable writes. |
| A log misstates the transition or a revocation erases history. | QA compares the emitter, signature topic, indexed publisher and digest, and timestamp data against independently built expected log bytes. It checks stored timestamps, block numbers, and ordered pages after each generated operation. |
| One publisher's action affects another publisher or digest. | The model checks all tracked publisher/digest pairs and their pages after every operation, including pairs untouched by that operation. |

## Reproduce

Use Node.js 22 and npm 10 or 11. Run from the repository root.

```sh
npm ci --prefix contracts --ignore-scripts --no-audit --no-fund
node tests/security/registry.test.mjs
npm test --prefix contracts
node packages/protocol/v1/check.cjs contracts
```

## Observed results

Run on 2026-12-01 using Windows, Node.js 22.19.0, npm 10.9.3, Solidity
0.8.30+commit.73712a01.Emscripten.clang, EthereumJS Common/EVM/Util 10.1.0,
and ethers 6.15.0.

Both the independent suite and the contract suite reported:

```text
# tests 6
# pass 6
# fail 0
# skipped 0
```

The QA suite reported 104 strict calldata prefixes and 3 invalid page
sizes. Its four seeds covered 512 operations. Each seed covered all six
model outcomes.

| Seed | Registered | Revoked | AlreadyRegistered | AlreadyRevoked | RegistrationNotFound | UnauthorizedPublisher |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `0x10c0ffee` | 20 | 11 | 42 | 20 | 16 | 19 |
| `0x519db211` | 19 | 17 | 36 | 20 | 14 | 22 |
| `0x7164a392` | 20 | 20 | 46 | 17 | 8 | 17 |
| `0xf2ac400d` | 20 | 14 | 43 | 14 | 13 | 24 |

The protocol check reported:

```text
PASS ABI matches Solidity 0.8.30+commit.73712a01.Emscripten.clang (12 entries)
PASS SHA-256 vectors and register/revoke calldata preserve all 32 bytes
PASS version, three registration tuples, and publisher pages round-trip
PASS two indexed event layouts and five custom-error payloads
```

The review found no high-severity contract defect in the tested scope.

## Scope limits and deployment risks

- Execution used a local Paris EVM with synthetic accounts and digests.
  Live ME Network bytecode compatibility, transaction receipts, finality, and
  reorganization behavior require separate evidence.
- The public registry supports multiple publishers per digest. A matching
  digest records a publisher's registration, and the publisher's identity
  and any ownership claims require separate evidence.
- The 100-entry page cap bounds one call. A popular digest can require many
  calls. Cross-page consistency depends on the client's block-pinned reads
  described in the protocol.
- The state-machine runs sample deterministic sequences. An independent QA
  failure or an unresolved high-severity finding must block deployment.

[protocol]: ../../docs/adr/0002-registry-protocol-v1.md
[contract-pr]: https://github.com/yelinyao2007/dockprint/pull/6
