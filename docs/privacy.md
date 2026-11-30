# Dockprint privacy constraints

## Handling selected files

- Read selected files in the browser. Keep raw video, audio, frames, thumbnails,
  partial bytes, file paths, file names and extracted media metadata out of all
  outgoing requests, wallet calls, chain records, logs and telemetry.
- Keep selected files and intermediates in memory. Do not persist them in browser
  storage, caches or databases. Release application references on completion,
  replacement or cancellation. Scope each operation to the selected file so an
  earlier result cannot be submitted for a later selection.
- Local hashing must work with networking disabled after the app loads. Selecting
  a file and calculating its fingerprint must never send the fingerprint. Prompt
  for a public registry write or an RPC lookup as a distinct user action.

## Registry and lookup data

- Registration and revocation may expose the fingerprint, the publisher's wallet
  address and transaction metadata on-chain. Use only the data needed by the
  registry. Show the chain, wallet and digest to the publisher before wallet
  confirmation. Never collect signing keys, seed phrases or passwords.
- A verification lookup can expose the digest to the RPC provider, which may
  associate it with network metadata such as the user's IP address. A verifier
  can always stop at viewing the locally computed digest. Verification requires
  no wallet connection, signature or transaction.
- Public fingerprints can be linked to copies of a file and to wallet history.
  Revocation changes registry status and leaves the original record available.
  Explain these properties before the first write. Use provenance and wallet
  registration language in product copy and make no copyright ownership claims.

## Implementation checks

- Serve a reviewed app bundle. Keep analytics, session replay, remote error
  reporting and third-party scripts out of the file and wallet flows. Restrict
  network access to approved app, wallet and verified RPC flows.
- Use synthetic fixtures. During browser QA, exercise selection, hashing,
  cancellation, lookup, registration and revocation. Inspect requests and wallet
  payloads for file bytes, file metadata and premature digest disclosure. Check
  that a failed, stale or partial RPC lookup cannot show `Not registered`.
- Keep user data, secrets and credentials out of repository files and test
  evidence. Cross-reference the
  [architecture record](adr/0001-provenance-architecture.md) when changing any
  data flow or adding an external component.
