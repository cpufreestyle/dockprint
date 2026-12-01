# ME Beta Testnet registry

The registry lifecycle runs locally with synthetic data. Live deployment and
smoke checks are deferred until an approved disposable testnet signer and free
Hub funds are available.

## Run the local smoke check

Run these commands from the repository root with Node.js 22.

```sh
npm ci --prefix contracts --ignore-scripts --no-audit --no-fund
node contracts/smoke-registry.mjs
```

The command deploys the registry artifact to a fresh in-memory Paris EVM. It
checks the stored runtime bytecode, then reads, registers and revokes the
SHA-256 digest of `abc` with a synthetic caller. It checks that the original
registration fields and publisher index survive revocation and that both EVM
execution results contain the expected events. It exits nonzero on a failed
check. This run uses no wallet, RPC, public funds or video data.

## Build and verify the artifact

Build from a clean checkout with Node.js 22 and npm 10 or 11. The compiler reads
`contracts/DockprintRegistryV1.sol` and
`packages/protocol/v1/IDockprintRegistryV1.sol` and checks its ABI against
`packages/protocol/v1/abi.json`. Use the Solidity version in
`contracts/package-lock.json`, target `paris`, and leave the optimizer disabled.
The source and ABI match the accepted DOCK-5 commit
`44db68eee5dcd69aaccd6838cb4733fc58913980`.

```sh
npm ci --prefix contracts --ignore-scripts --no-audit --no-fund
npm test --prefix contracts
node packages/protocol/v1/check.cjs contracts
node contracts/build-registry.mjs > registry-v1.json
python -B deployment/check-me-testnet.py
```

`registry-v1.json` contains the compiler version, EVM target, ABI, creation
bytecode and runtime bytecode. Keep the generated file local. Record the build
commit alongside the observed deployment results.

## Deploy with the approved signer

1. Run the read-only probe and require the EVM chain ID `400` (`0x190`) and the
   Hub chain ID `mechain_400-1`. Use the endpoint documented by the official SDK
   from a local process. Its default RPC uses HTTP. A hosted HTTPS wallet flow
   requires a verified HTTPS endpoint. [SDK EVM operations][sdk] ·
   [Hub network details][hub]
2. Select the approved disposable ETH-derived wallet in the local signer.
   Confirm its EVM address and its corresponding `me1` address. Use the Hub
   faucet and verify sufficient EVM gas balance with `eth_getBalance` at the
   `0x` address. The faucet offers 2 free test MEC per address per day and uses
   email verification. [SDK wallet management][wallet] · [Official faucet][faucet]
3. With an initialized testnet SDK and the approved wallet available for local
   signing, call `sdk.contract.deployEvmContract` with the approved `me1`
   `sender`, the artifact `abi` and `bytecode`, and `constructorArgs: []`.
   Check the gas estimate and available free balance before signing. Record
   the transaction hash immediately. If the outcome is uncertain, resolve the
   hash and sender nonce before retrying. [SDK deployment method][sdk]
4. Fetch `eth_getTransactionReceipt` and require a successful status and a
   contract address. Confirm `eth_getCode(address, "latest")` equals the
   artifact's `deployedBytecode`. Record the chain ID, address, receipt,
   transaction hash, block number and block hash. Look up the actual transaction
   and address in the testnet explorer and record the results and URLs.
   [Official testnet explorer][explorer]

## Verify the lifecycle on chain

Use `sdk.contract.queryEvmContract` for reads and
`sdk.contract.executeEvmContract` for the two writes. Supply the deployed
`contractAddress` and the artifact's `abi` to each. Use the approved `me1`
`sender` for writes and the corresponding `0x` address as `publisher` in ABI
arguments. Use a synthetic SHA-256 value such as the digest of the UTF-8 text
`abc`, `0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`.
[SDK methods][sdk]

| Step | Check |
| --- | --- |
| Read before registration | `protocolVersion()` returns `1`. `getRegistration(publisher, digest)` returns status `0` and zero metadata. |
| Register and read | `register(digest)` succeeds and emits `Registered` for the publisher and digest. The tuple reports status `1` and records the receipt block and its timestamp. |
| Revoke and read | `revoke(publisher, digest)` succeeds and emits `Revoked` for the same pair. Status is `2`, the original block and timestamp are preserved, and the revocation fields match its receipt block and timestamp. |
| Check retained history | `getPublishers(digest, 0, 1)` returns the publisher and a total of `1`. Both lifecycle logs remain available from the transaction receipts. |

Record confirmed receipt hashes, decoded events, and read outputs. If a lookup
is missing from the explorer, record the actual lookup result and keep explorer
verification pending.

## Preflight evidence from 2026-12-01 UTC

- The read-only probe exited `0` with eight successful checks. EVM returned
  `0x190`, block `5616816`, and the expected SHA-256 precompile result. Hub
  reported `mechain_400-1` at block `5616818` with `catching_up: false`. The
  explorer and faucet entry pages returned HTTP 200. [Prior feasibility evidence][feasibility]
- Local Solidity `0.8.30+commit.73712a01.Emscripten.clang` compiled for Paris.
  Both artifact builds matched. The contract suite reported 6 passed and 0
  failed, and all 6 protocol checks passed. SHA-256 of creation bytecode bytes
  was `64c24765c431b3eb45d4ad103e85d8b4227d541e59dc87783bdd541d50bf95b2`.
  SHA-256 of runtime bytecode bytes was
  `2fafad347d5a063d6e65c7f3b02600bff9c03c25df89e0828ae46341c651b17b`.

[sdk]: https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract
[wallet]: https://github.com/openmetaearth/meta-earth-js-sdk#wallet-management-sdkwallet
[hub]: https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md#test-network
[faucet]: https://www.mec.me/en-US/faucet
[explorer]: https://www.explorer-testnet.me/
[feasibility]: me-testnet-feasibility.md
