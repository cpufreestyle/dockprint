import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import solc from "solc";

const contractFile = "contracts/DockprintRegistryV1.sol";
const interfaceFile = "packages/protocol/v1/IDockprintRegistryV1.sol";
const evmVersion = "paris";

function readSource(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
}

export function buildRegistry() {
  const input = {
    language: "Solidity",
    sources: {
      [contractFile]: { content: readSource(contractFile) },
      [interfaceFile]: { content: readSource(interfaceFile) },
    },
    settings: {
      evmVersion,
      outputSelection: {
        [contractFile]: {
          DockprintRegistryV1: ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"],
        },
      },
    },
  };
  const compilation = JSON.parse(solc.compile(JSON.stringify(input)));
  const diagnostics = compilation.errors ?? [];
  assert.equal(diagnostics.length, 0, diagnostics.map(({ formattedMessage }) => formattedMessage).join("\n"));

  const { abi, evm } = compilation.contracts[contractFile].DockprintRegistryV1;
  const protocolAbi = JSON.parse(readSource("packages/protocol/v1/abi.json"));
  assert.deepEqual(abi, protocolAbi, "Compiled ABI differs from the v1 protocol ABI");

  return {
    compiler: solc.version(),
    evmVersion,
    abi,
    bytecode: `0x${evm.bytecode.object}`,
    deployedBytecode: `0x${evm.deployedBytecode.object}`,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(`${JSON.stringify(buildRegistry(), null, 2)}\n`);
}
