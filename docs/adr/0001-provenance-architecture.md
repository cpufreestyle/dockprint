# ADR 0001 — Repository and provenance architecture

**Status** Proposed for review in DOCK-1.

## Context

Dockprint needs a reproducible way to register a fingerprint of a specific video
file, verify it using a local copy, and preserve its registration history after
publisher revocation. The registry is the source of record. The browser owns
file selection and hashing. The wallet authorizes registry writes.

## Repository layout and toolchains

| Path | Owner | Responsibility |
| --- | --- | --- |
| Root configuration, `.github/` | Lead | Toolchain, lockfile, common checks and CI |
| `docs/adr/`, `docs/privacy.md` | Lead | Architecture and privacy specifications |
| `packages/protocol/` | Lead | Planned shared digest types, encoders and registry ABI |
| `web/`, `design/` | Web | TypeScript browser app, local hashing, wallet UI and design assets |
| `contracts/` | Chain | Registry and contract tests |
| `deployment/` | Chain | Deployment artifacts and official network evidence |
| `tests/security/`, `tests/e2e/`, `tests/acceptance/` | QA | Independent security, end-to-end and acceptance checks |
| Other `docs/`, `demo/`, `submission/` | Delivery | User documentation, demo and submission materials |

Use Node.js 22 and npm 10 or 11 for repository checks and TypeScript work. Commit
the root lockfile and use `npm ci` in CI. Add npm workspace entries as JavaScript
packages land. Target modern browsers with `File`, typed arrays and Web Workers.
Test the supported browser versions, file-size handling and cancellation in the
web implementation before making compatibility claims.

Use Solidity and Foundry for the EVM design target established by DOCK-2's
read-only ME Beta Testnet checks. Pin Foundry and the compiler with the first
contract changes. Run `forge build` and `forge test` from `contracts/` locally
and in CI when the contract lands. Use `anvil` for local integration. Web and
protocol changes will add their install, type-check, build and test commands to
the README and CI as they land. [DOCK-2 evidence PR][network-evidence],
[Foundry installation and version selection][foundry].

CI starts with the reproducible README commands, a read-only token and
SHA-pinned actions. Add deterministic contract, browser and integration checks
using synthetic fixtures and a local chain or mock when the relevant code lands.
Keep testnet evidence in its own review, with no live chain writes in routine CI.

## Actors and trust boundaries

| Actor or component | Responsibility and trust boundary |
| --- | --- |
| Publisher | Selects a local file and uses a wallet to register or revoke a digest. |
| Verifier | Selects a local file. May query the registry without a wallet or signing. |
| Browser | Reads, hashes and compares local bytes. Trusts the served app, dependencies and browser runtime to enforce file privacy. |
| Wallet | Keeps signing keys and confirms writes. Its account and chain can change. |
| Registry and chain | Enforce signer authorization and state transitions, and preserve event history. |
| RPC provider | Relays calls and exposes chain data. Can observe queries and may return stale, incomplete or unavailable data. |

The browser sends the wallet a transaction request for the verified registry and
sends the RPC provider only the fields needed for a user-initiated lookup. The
baseline uses browser-to-wallet and browser-to-RPC calls and has no application
server, media store or indexer. The wallet/registry integration must validate the
selected chain and account at signing. Registry reads are tied to a configured
chain and deployment, independent of any wallet selection.

## Fingerprint and identity

- Hash the exact file bytes from first to last with SHA-256, defined in FIPS
  180-4. Exclude file names and browser metadata from the hash input. Transcoding,
  container rewrites and other byte changes produce a different fingerprint in
  practice. [NIST FIPS 180-4][sha256].
- Use the 32 output bytes in their original order. The application representation
  is `0x` followed by exactly 64 lowercase ASCII hexadecimal digits. Preserve
  leading zeros. Pass the same bytes as `bytes32` across the EVM ABI.
- Keep hashing and byte comparison in the browser. A bounded-memory incremental
  implementation may feed successive chunks into one SHA-256 state. Web Crypto's
  `digest` takes the complete input buffer. DOCK-6 will validate the hashing
  implementation against standard vectors and cover binary input, leading zeros,
  and chunk boundaries. [W3C Web Cryptography, digest operation][webcrypto].
- The authenticated transaction sender is the publisher. A wallet address
  identifies control of that account within the configured chain and registry.
  The initial model has no publisher transfer or delegated revocation. Publisher
  names and claims of human identity, authorship or copyright are outside scope.

## Registration, revocation and history

Each registry keys a record by `(publisher, digest)`. Several publishers can
independently register the same digest. Verification presents publisher-specific
status so one publisher's action has no effect on another's record.

| Prior state | Operation | Outcome |
| --- | --- | --- |
| Absent | Publisher registers its digest | Active record and a registration event |
| Active or revoked | Same publisher registers the same digest | Reject duplicate and preserve history |
| Active | Original publisher revokes | Revoked record and a revocation event |
| Absent or revoked | Revoke the record | Reject and preserve existing state |
| Active | Another account tries to revoke the publisher's record | Reject and preserve existing state |

Revocation is terminal for that publisher and digest in this registry. Keep the
original record and both event types queryable. Use current registry state for
status and canonical chain ordering for history. Treat submission as pending
until confirmed under the network's verified confirmation policy. Refresh status
after confirmation or reorganization. Display `Not registered` only after a
successful lookup with sufficient coverage. An RPC error, unsupported deployment
or incomplete lookup is an unavailable verification result. A revoked record
remains visible with `Revoked` status and its history.

## Consequences and open decisions

- A matching fingerprint associates an exact local file with the status of a
  wallet's registry record. It cannot establish authenticity, creation time,
  authorship, license, or copyright ownership.
- An exact file already available to a viewer can be matched against a public
  digest. Public records link to wallet addresses, and revocation leaves that
  link in history. [Privacy constraints](../privacy.md).
- DOCK-2 owns official testnet feasibility and records the network configuration,
  source URLs, access dates and verification evidence. A public HTTPS EVM RPC,
  browser signing and usable free funds remain open. Hold hosted wallet
  integration until the RPC and wallet flow are verified. Testnet deployment
  requires verified parameters, human approval, an approved disposable signer
  and free faucet funds. [DOCK-2 evidence PR][network-evidence].
- DOCK-3 owns the interface details, including ABI, error names, and how lookup
  enumerates publishers and paginates history. The interface needs reliable
  completeness and availability signals for the verification statuses above.
- Human authorization is required to release any downstream implementation wave.

[sha256]: https://csrc.nist.gov/pubs/fips/180-4/upd1/final
[webcrypto]: https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#SubtleCrypto-method-digest
[foundry]: https://www.getfoundry.sh/introduction/installation#installing-specific-versions
[network-evidence]: https://github.com/yelinyao2007/dockprint/pull/1
