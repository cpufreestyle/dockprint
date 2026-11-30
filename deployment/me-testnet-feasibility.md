# DOCK-2 · ME Network Beta Testnet feasibility

Official sources accessed and network probes run on **2026-11-29 UTC**.

## Recommendation

**Go for EVM as the testnet design target. No-go for a signed deployment or hosted browser integration until the remaining checks are complete.** Meta Earth's published EVM endpoint returned the expected chain ID, a fresh block, and the correct result from an actual read-only EVM call. The same-height Hub block and live CosmWasm parameters corroborate the documented dual-VM environment. [Meta Earth Developer Center](https://www.mec.me/en-US/developer-center) · [Meta Earth JS SDK](https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract)

Use the official SDK's Solidity example targeting `paris` as a conservative compiler baseline if EVM implementation is released. The supported fork and compiler target for Dockprint bytecode still need validation. A later signed test requires human authorization, a disposable testnet signer, usable free Hub funds, and a repeat chain-ID check. Keep the hosted-browser design conditional on a verified HTTPS EVM RPC and a working wallet flow. [Meta Earth SDK Solidity example](https://github.com/openmetaearth/meta-earth-js-sdk#react-demo-app)

## Published parameters and live evidence

| Item | Official parameter | Observed or pending |
| --- | --- | --- |
| EVM chain and public JSON-RPC | Chain ID `400` (`0x190`), `http://118.175.0.249:8545`. [SDK EVM operations](https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract) | Anonymous `eth_chainId`, latest block and `eth_call` succeeded. The SDK endpoint uses plaintext HTTP. No official public HTTPS EVM RPC was located in the reviewed sources. Browser CORS and wallet compatibility remain unverified. |
| Cosmos / CometBFT Hub | Chain ID `mechain_400-1`, currency symbol `MEC`, RPC `https://beta-hub-26657.explorer-testnet.me`, REST `https://beta-hub-1317.explorer-testnet.me`. [ME Hub development guide](https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md#test-network) | CometBFT `/status` and REST `node_info` both reported `mechain_400-1`. The CometBFT node reported `catching_up: false`. Use the separate EVM RPC for `eth_*` calls. EVM gas funding and denomination conversion were untested. |
| CosmWasm | Meta Earth describes parallel EVM and Wasm support. [Developer Center](https://www.mec.me/en-US/developer-center) · [ME Hub development guide](https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md#wasm-smart-contract-development) | The Hub REST CosmWasm params endpoint returned code-upload permission `Everybody`. This check establishes module availability. Instantiation and execution were untested. |
| Public testnet explorer | `https://www.explorer-testnet.me/`. [ME Hub development guide](https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md#testnet-explorer) | HTTP 200 for the HTML entry page. EVM transaction and contract links, indexing, and source verification remain unverified. |
| Free faucet | Hub and DA are listed. The faucet offers 2 free test MEC per address per day, resets at 00:00 UTC, and asks for a testnet address and email verification code. [Official faucet](https://www.mec.me/en-US/faucet) | The official form was available to inspect and returned HTTP 200 with a browser user agent. The same URL returned HTTP 403 to the default Python user agent in the first run. Email delivery, address acceptance, redemption and credit usable for EVM gas remain untested. |

## SDK and wallet

- The official TypeScript SDK uses ethers.js for EVM operations and supports browser and Node.js environments. Meta Earth's network documentation also describes direct ethers.js integration. The smoke probe demonstrates that the public RPC accepts standard read methods directly. [Meta Earth JS SDK](https://github.com/openmetaearth/meta-earth-js-sdk) · [Network details](https://github.com/openmetaearth/me-docs/blob/main/docs/getting-started-for-developers/network-details.md#testnet-tools)
- SDK deployments and writes use a locally signed transaction from an ETH-derived `me1…` wallet (`addressType: 'eth'`). The SDK documents conversion between that address form and `0x…`. Native Cosmos derivation is the SDK's default, so the account type must be explicit for that write path. [SDK wallet management](https://github.com/openmetaearth/meta-earth-js-sdk#wallet-management-sdkwallet) · [SDK EVM operations](https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract)
- The official Hub guide describes MetaMask integration, and Meta Earth's Beta Testnet announcement references its extension wallet. Provider discovery, chain addition or switching, signing, and use of a faucet-funded ETH-derived account remain untested. The SDK explicitly identifies mixed-content blocking when an HTTPS app calls its HTTP default. [ME Hub frontend guide](https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md#web-frontend-development) · [Beta Testnet announcement](https://www.mec.me/en-US/developer-blog/meta-earth-beta-testnet-v2-0-17-upgrade-announcement) · [SDK EVM operations](https://github.com/openmetaearth/meta-earth-js-sdk#evm-contract-operations-sdkcontract)
- HARBOR requires a core feature running on ME Network and asks for run records. The published submission requirements reviewed here leave testnet-only eligibility ambiguous. The probe is feasibility evidence. [HARBOR submission requirements](https://www.mec.me/en-US/hackathon/harbor)

## Reproduce the read-only checks

From the repository root, run the standard-library Python probe. The recorded run used Python 3.9.0. Exit `0` means the eight probes completed successfully. The SHA-256 check sends the fixed synthetic input `abc` to the EVM precompile through `eth_call`. No signer, wallet, faucet claim, transaction, or user data is involved.

```sh
python -B deployment/check-me-testnet.py
```

Output from the assigned worktree on 2026-11-29, exit `0`:

```text
Probe started UTC 2026-11-29T15:56:25+00:00
OK eth_chainId: "0x190"
OK eth_getBlockByNumber(latest): {"height": 5582373, "time_utc": "2026-11-29T15:56:02+00:00"}
OK eth_call(SHA-256): "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
OK Hub CometBFT /status: {"network": "mechain_400-1", "height": 5582373, "time_utc": "2026-11-29T15:56:02.854224975Z", "catching_up": false}
OK Hub REST node_info: "mechain_400-1"
OK Hub CosmWasm upload permission: "Everybody"
OK Explorer page: {"status": 200, "url": "https://www.explorer-testnet.me/"}
OK Faucet page: {"status": 200, "url": "https://www.mec.me/en-US/faucet"}
```
