import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Common, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM } from "@ethereumjs/evm";
import { createAddressFromString } from "@ethereumjs/util";
import { Interface, MaxUint256, getAddress, getBytes, hexlify, toBeHex } from "ethers";
import solc from "solc";

const contractFile = "contracts/DockprintRegistryV1.sol";
const interfaceFile = "packages/protocol/v1/IDockprintRegistryV1.sol";
const readRepoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const abi = JSON.parse(readRepoFile("packages/protocol/v1/abi.json"));
const registry = new Interface(abi);
const compilation = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: {
    [contractFile]: { content: readRepoFile(contractFile) },
    [interfaceFile]: { content: readRepoFile(interfaceFile) },
  },
  settings: {
    evmVersion: "paris",
    outputSelection: { [contractFile]: { DockprintRegistryV1: ["abi", "evm.bytecode.object"] } },
  },
})));

assert.deepEqual(compilation.errors ?? [], []);
const compiled = compilation.contracts[contractFile].DockprintRegistryV1;

const publisher = "0x1111111111111111111111111111111111111111";
const otherPublisher = "0x2222222222222222222222222222222222222222";
const digest = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const zeroDigest = toBeHex(0, 32);
const leadingZeroDigest = "0x00bc4b668ccce3ae825dbc18d6ff1dcdd9ec14b284c4f161fa5cfbb2d5069534";
const absent = [0n, 0n, 0n, 0n, 0n];
const registeredAt = 1_800_000_000n;
const registeredBlock = 850n;
const revokedAt = registeredAt + 12n;
const revokedBlock = registeredBlock + 1n;

function block(number, timestamp) {
  return {
    header: {
      number,
      timestamp,
      coinbase: createAddressFromString(toBeHex(0, 20)),
      difficulty: 0n,
      prevRandao: new Uint8Array(32),
      gasLimit: 30_000_000n,
      baseFeePerGas: 0n,
      getBlobGasPrice: () => undefined,
    },
  };
}

async function fixture() {
  const evm = await createEVM({ common: new Common({ chain: Mainnet, hardfork: Hardfork.Paris }) });
  const deployment = await evm.runCall({
    caller: createAddressFromString(publisher),
    data: getBytes(`0x${compiled.evm.bytecode.object}`),
  });
  assert.equal(deployment.execResult.exceptionError, undefined);
  const address = deployment.createdAddress;
  assert.ok(address);

  async function call(data, caller, options) {
    const result = await evm.runCall({
      to: address,
      caller: createAddressFromString(caller),
      data: getBytes(data),
      block: block(registeredBlock, registeredAt),
      gasLimit: 1_000_000n,
      ...options,
    });
    return result.execResult;
  }

  function send(name, args, caller, options) {
    return call(registry.encodeFunctionData(name, args), caller, options);
  }

  async function read(name, args) {
    const result = await send(name, args, otherPublisher, { isStatic: true });
    assert.equal(result.exceptionError, undefined);
    return registry.decodeFunctionResult(name, result.returnValue).toArray(true);
  }

  return { call, send, read, address: address.toString() };
}

function expectEvent(result, address, name, args) {
  assert.equal(result.exceptionError, undefined);
  assert.equal(result.logs?.length, 1);
  const [emitter, topics, data] = result.logs[0];
  const expected = registry.encodeEventLog(name, args);
  assert.equal(hexlify(emitter), address);
  assert.deepEqual(topics.map(hexlify), expected.topics);
  assert.equal(hexlify(data), expected.data);
}

function expectRevert(result, returnData) {
  assert.equal(result.exceptionError?.error, "revert");
  assert.equal(hexlify(result.returnValue), returnData);
  assert.equal(result.logs?.length ?? 0, 0);
}

test(`compiles with Solidity ${solc.version()} for Paris and matches the 12-entry v1 ABI`, () => {
  assert.equal(abi.length, 12);
  assert.deepEqual(compiled.abi, abi);
});

test("reports protocol v1, registers exact digests including zero, and records sender and block", async () => {
  const { address, send, read } = await fixture();
  assert.deepEqual(await read("protocolVersion", []), [1n]);
  assert.deepEqual(await read("getRegistration", [publisher, digest]), absent);
  assert.deepEqual(await read("getPublishers", [digest, 0, 1]), [[], 0n]);

  for (const fingerprint of [digest, leadingZeroDigest, zeroDigest]) {
    expectEvent(await send("register", [fingerprint], publisher), address, "Registered",
      [publisher, fingerprint, registeredAt]);
    assert.deepEqual(await read("getRegistration", [publisher, fingerprint]),
      [1n, registeredAt, 0n, registeredBlock, 0n]);
    assert.deepEqual(await read("getPublishers", [fingerprint, 0, 1]), [[publisher], 1n]);
  }
  assert.deepEqual(await read("getRegistration", [otherPublisher, digest]), absent);
});

test("rejects duplicate, unauthorized, and missing writes without modifying records or logs", async () => {
  const { address, send, read } = await fixture();
  const unauthorizedData = registry.encodeErrorResult("UnauthorizedPublisher", [otherPublisher, publisher]);
  expectRevert(await send("revoke", [publisher, digest], otherPublisher), unauthorizedData);
  expectRevert(await send("revoke", [publisher, digest], publisher),
    registry.encodeErrorResult("RegistrationNotFound", [publisher, digest]));
  assert.deepEqual(await read("getPublishers", [digest, 0, 1]), [[], 0n]);

  expectEvent(await send("register", [digest], publisher), address, "Registered",
    [publisher, digest, registeredAt]);
  expectRevert(await send("register", [digest], publisher, { block: block(revokedBlock, revokedAt) }),
    registry.encodeErrorResult("AlreadyRegistered", [publisher, digest]));
  expectRevert(await send("revoke", [publisher, digest], otherPublisher), unauthorizedData);
  assert.deepEqual(await read("getRegistration", [publisher, digest]),
    [1n, registeredAt, 0n, registeredBlock, 0n]);
  assert.deepEqual(await read("getPublishers", [digest, 0, 2]), [[publisher], 1n]);
});

test("rejects malformed calldata and value sent to nonpayable writes", async () => {
  const { call, send, read } = await fixture();
  const registration = registry.encodeFunctionData("register", [digest]);
  const revocation = registry.encodeFunctionData("revoke", [publisher, digest]);
  const invalidAddressPadding = `${revocation.slice(0, 10)}01${revocation.slice(12)}`;
  for (const data of [
    registration.slice(0, 10), registration.slice(0, -2), revocation.slice(0, -2), invalidAddressPadding,
  ]) {
    expectRevert(await call(data, publisher), "0x");
  }
  expectRevert(await send("register", [digest], publisher, { value: 1n, skipBalance: true }), "0x");
  assert.deepEqual(await read("getRegistration", [publisher, digest]), absent);
  assert.deepEqual(await read("getPublishers", [digest, 0, 1]), [[], 0n]);
});

test("revocation is terminal, preserves event and storage history, and affects only its publisher", async () => {
  const { address, send, read } = await fixture();
  const registration = await send("register", [digest], publisher);
  expectEvent(await send("register", [digest], otherPublisher), address, "Registered",
    [otherPublisher, digest, registeredAt]);
  expectEvent(await send("register", [zeroDigest], publisher), address, "Registered",
    [publisher, zeroDigest, registeredAt]);
  expectEvent(await send("revoke", [publisher, zeroDigest], publisher), address, "Revoked",
    [publisher, zeroDigest, registeredAt]);
  assert.deepEqual(await read("getRegistration", [publisher, zeroDigest]),
    [2n, registeredAt, registeredAt, registeredBlock, registeredBlock]);

  const later = { block: block(revokedBlock, revokedAt) };
  expectEvent(await send("revoke", [publisher, digest], publisher, later), address, "Revoked",
    [publisher, digest, revokedAt]);
  expectRevert(await send("revoke", [publisher, digest], publisher, later),
    registry.encodeErrorResult("AlreadyRevoked", [publisher, digest]));
  expectRevert(await send("revoke", [publisher, digest], otherPublisher, later),
    registry.encodeErrorResult("UnauthorizedPublisher", [otherPublisher, publisher]));
  expectRevert(await send("register", [digest], publisher, later),
    registry.encodeErrorResult("AlreadyRegistered", [publisher, digest]));
  expectEvent(registration, address, "Registered", [publisher, digest, registeredAt]);
  assert.deepEqual(await read("getRegistration", [publisher, digest]),
    [2n, registeredAt, revokedAt, registeredBlock, revokedBlock]);
  assert.deepEqual(await read("getRegistration", [otherPublisher, digest]),
    [1n, registeredAt, 0n, registeredBlock, 0n]);
  assert.deepEqual(await read("getPublishers", [digest, 0, 2]), [[publisher, otherPublisher], 2n]);
});

test("returns ordered pages across the 100-address cap and rejects invalid page sizes", async () => {
  const { send, read } = await fixture();
  const publishers = Array.from({ length: 101 }, (_, index) => getAddress(toBeHex(4096 + index, 20)));
  for (const account of publishers) {
    const result = await send("register", [digest], account);
    assert.equal(result.exceptionError, undefined);
  }

  assert.deepEqual(await read("getPublishers", [digest, 0, 100]), [publishers.slice(0, 100), 101n]);
  assert.deepEqual(await read("getPublishers", [digest, 100, 100]), [publishers.slice(100), 101n]);
  assert.deepEqual(await read("getPublishers", [digest, 101, 1]), [[], 101n]);
  assert.deepEqual(await read("getPublishers", [digest, MaxUint256, 1]), [[], 101n]);
  for (const limit of [0n, 101n, MaxUint256]) {
    const result = await send("getPublishers", [digest, MaxUint256, limit], publisher);
    expectRevert(result, registry.encodeErrorResult("InvalidPageSize", [limit]));
  }
});
