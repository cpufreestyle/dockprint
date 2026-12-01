import assert from "node:assert/strict";
import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM } from "@ethereumjs/evm";
import { createAddressFromString } from "@ethereumjs/util";
import { Interface, getBytes, hexlify, ZeroAddress } from "ethers";

export function localBlock(number, timestamp) {
  return {
    header: {
      number,
      timestamp,
      coinbase: createAddressFromString(ZeroAddress),
      difficulty: 0n,
      prevRandao: new Uint8Array(32),
      gasLimit: 30_000_000n,
      baseFeePerGas: 0n,
      getBlobGasPrice: () => undefined,
    },
  };
}

export async function deployLocalRegistry({ artifact, deployer, reader, initialBlock }) {
  const common = createCustomCommon({ name: "dockprint-local", chainId: 31337 }, Mainnet, {
    hardfork: Hardfork.Paris,
  });
  const evm = await createEVM({ common });
  const registry = new Interface(artifact.abi);
  const { createdAddress, execResult } = await evm.runCall({
    caller: createAddressFromString(deployer),
    data: getBytes(artifact.bytecode),
    block: initialBlock,
  });
  assert.equal(execResult.exceptionError, undefined);
  assert.ok(createdAddress);
  assert.equal(hexlify(await evm.stateManager.getCode(createdAddress)), artifact.deployedBytecode);

  async function call(data, caller, options) {
    const result = await evm.runCall({
      to: createdAddress,
      caller: createAddressFromString(caller),
      data: getBytes(data),
      block: initialBlock,
      gasLimit: 1_000_000n,
      ...options,
    });
    return result.execResult;
  }

  function send(method, args, caller, options) {
    return call(registry.encodeFunctionData(method, args), caller, options);
  }

  async function read(method, args, block = initialBlock) {
    const result = await send(method, args, reader, { isStatic: true, block });
    assert.equal(result.exceptionError, undefined);
    return registry.decodeFunctionResult(method, result.returnValue).toArray(true);
  }

  return { call, send, read, address: createdAddress.toString() };
}
