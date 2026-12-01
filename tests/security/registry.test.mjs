import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

// Use the contract's lockfile without adding dependencies to the QA suite.
const require = createRequire(new URL("../../contracts/package.json", import.meta.url));
const { Common, Hardfork, Mainnet } = require("@ethereumjs/common");
const { createEVM } = require("@ethereumjs/evm");
const { createAddressFromString } = require("@ethereumjs/util");
const { Interface, MaxUint256, getBytes, hexlify, id, toBeHex } = require("ethers");
const solc = require("solc");

const source = "contracts/DockprintRegistryV1.sol";
const protocol = "packages/protocol/v1";
const readRepoFile = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const abi = new Interface(JSON.parse(readRepoFile(`${protocol}/abi.json`)));
const compilation = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: {
    [source]: { content: readRepoFile(source) },
    [`${protocol}/IDockprintRegistryV1.sol`]: {
      content: readRepoFile(`${protocol}/IDockprintRegistryV1.sol`),
    },
  },
  settings: {
    evmVersion: "paris",
    outputSelection: { [source]: { DockprintRegistryV1: ["evm.bytecode.object"] } },
  },
})));
assert.deepEqual(compilation.errors ?? [], []);
const creationCode = compilation.contracts[source].DockprintRegistryV1.evm.bytecode.object;

const accounts = Array.from({ length: 5 }, (_, index) => toBeHex(0x1000 + index, 20));
const [alice, bob] = accounts;
const digests = [
  toBeHex(0, 32),
  toBeHex(1, 32),
  toBeHex(MaxUint256, 32),
  `0x${createHash("sha256").update("Dockprint synthetic input").digest("hex")}`,
];
const absent = [0n, 0n, 0n, 0n, 0n];

function blockAt(step) {
  return {
    header: {
      number: 1_000n + BigInt(step),
      timestamp: 1_800_000_000n + 12n * BigInt(step),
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
    caller: createAddressFromString(alice),
    data: getBytes(`0x${creationCode}`),
  });
  assert.equal(deployment.execResult.exceptionError, undefined);
  const address = deployment.createdAddress;
  assert.ok(address);

  async function call(data, caller, step, options = {}) {
    const result = await evm.runCall({
      to: address,
      caller: createAddressFromString(caller),
      data: getBytes(data),
      gasLimit: 1_000_000n,
      block: blockAt(step),
      ...options,
    });
    return result.execResult;
  }

  function send(name, args, caller, step, options) {
    return call(abi.encodeFunctionData(name, args), caller, step, options);
  }

  async function read(name, args, step) {
    const result = await send(name, args, bob, step, { isStatic: true });
    assert.equal(result.exceptionError, undefined);
    return abi.decodeFunctionResult(name, result.returnValue).toArray(true);
  }

  return { call, send, read, address: address.toString() };
}

function expectRevert(result, name, args) {
  assert.equal(result.exceptionError?.error, "revert");
  assert.equal(hexlify(result.returnValue), name ? abi.encodeErrorResult(name, args) : "0x");
  assert.deepEqual(result.logs ?? [], []);
}

function expectEvent(result, address, name, publisher, digest, timestamp) {
  assert.equal(result.exceptionError, undefined);
  assert.equal(result.logs?.length, 1);
  const [emitter, topics, data] = result.logs[0];
  assert.equal(hexlify(emitter), address);
  assert.deepEqual(topics.map(hexlify), [
    id(`${name}(address,bytes32,uint64)`),
    toBeHex(publisher, 32),
    digest,
  ]);
  assert.equal(hexlify(data), toBeHex(timestamp, 32));
}

test("publisher authority follows the immediate caller and errors take precedence over record status", async () => {
  const { send, read, address } = await fixture();
  const [digest] = digests;
  const origin = createAddressFromString(alice);
  const unauthorized = (result) => expectRevert(result, "UnauthorizedPublisher", [bob, alice]);

  unauthorized(await send("revoke", [alice, digest], bob, 1, { origin }));
  expectEvent(await send("register", [digest], alice, 2), address,
    "Registered", alice, digest, blockAt(2).header.timestamp);
  expectEvent(await send("register", [digest], bob, 3, { origin }), address,
    "Registered", bob, digest, blockAt(3).header.timestamp);
  unauthorized(await send("revoke", [alice, digest], bob, 4, { origin }));
  expectEvent(await send("revoke", [alice, digest], alice, 5), address,
    "Revoked", alice, digest, blockAt(5).header.timestamp);
  unauthorized(await send("revoke", [alice, digest], bob, 6, { origin }));

  const registration = blockAt(2).header;
  const revocation = blockAt(5).header;
  const secondRegistration = blockAt(3).header;
  assert.deepEqual(await read("getRegistration", [alice, digest], 6),
    [2n, registration.timestamp, revocation.timestamp, registration.number, revocation.number]);
  assert.deepEqual(await read("getRegistration", [bob, digest], 6),
    [1n, secondRegistration.timestamp, 0n, secondRegistration.number, 0n]);
  assert.deepEqual(await read("getPublishers", [digest, 0, 100], 6), [[alice, bob], 2n]);
});

test("all strict write calldata prefixes and invalid page sizes revert without changing history", async (t) => {
  const { call, send, read, address } = await fixture();
  const [digest] = digests;
  expectEvent(await send("register", [digest], alice, 1), address,
    "Registered", alice, digest, blockAt(1).header.timestamp);
  expectEvent(await send("revoke", [alice, digest], alice, 2), address,
    "Revoked", alice, digest, blockAt(2).header.timestamp);
  const registration = await read("getRegistration", [alice, digest], 2);
  const history = await read("getPublishers", [digest, 0, 100], 2);
  const writeCalls = [
    abi.encodeFunctionData("register", [digest]),
    abi.encodeFunctionData("revoke", [alice, digest]),
  ];
  let prefixes = 0;
  for (const data of writeCalls) {
    for (let cutoff = 2; cutoff < data.length; cutoff += 2) {
      expectRevert(await call(data.slice(0, cutoff), alice, 3));
      prefixes++;
    }
  }
  for (const limit of [0n, 101n, MaxUint256]) {
    expectRevert(await send("getPublishers", [digest, MaxUint256, limit], alice, 3),
      "InvalidPageSize", [limit]);
  }
  assert.deepEqual(await read("getRegistration", [alice, digest], 3), registration);
  assert.deepEqual(await read("getRegistration", [bob, digest], 3), absent);
  assert.deepEqual(await read("getPublishers", [digest, 0, 100], 3), history);
  assert.deepEqual(await read("getPublishers", [digest, MaxUint256, 100], 3), [[], 1n]);
  t.diagnostic(`${prefixes} strict calldata prefixes and 3 invalid page sizes`);
});

function generator(seed) {
  let state = seed;
  return (upperBound) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % upperBound;
  };
}

function applyOperation(model, { register, caller, publisher }, header) {
  const previous = model.get(publisher);
  if (register) {
    if (previous) return "AlreadyRegistered";
    model.set(publisher, [1n, header.timestamp, 0n, header.number, 0n]);
    return "Registered";
  }
  if (caller !== publisher) return "UnauthorizedPublisher";
  if (!previous) return "RegistrationNotFound";
  if (previous[0] === 2n) return "AlreadyRevoked";
  model.set(publisher, [2n, previous[1], header.timestamp, previous[3], header.number]);
  return "Revoked";
}

for (const seed of [0x10c0ffee, 0x519db211, 0x7164a392, 0xf2ac400d]) {
  test(`publisher history matches the reference model (seed 0x${seed.toString(16)})`, async (t) => {
    const { send, read, address } = await fixture();
    const pick = generator(seed);
    const modelByDigest = new Map(digests.map((digest) => [digest, new Map()]));
    const outcomes = new Map();
    const steps = 128;

    for (let step = 1; step <= steps; step++) {
      const digest = digests[pick(digests.length)];
      const register = pick(2) === 0;
      const caller = accounts[pick(accounts.length)];
      const publisher = register || pick(3) !== 0 ? caller : accounts[pick(accounts.length)];
      const { header } = blockAt(step);
      const outcome = applyOperation(modelByDigest.get(digest), { register, caller, publisher }, header);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);

      try {
        const result = register
          ? await send("register", [digest], caller, step)
          : await send("revoke", [publisher, digest], caller, step);
        if (outcome === "Registered" || outcome === "Revoked") {
          expectEvent(result, address, outcome, publisher, digest, header.timestamp);
        } else {
          const args = outcome === "UnauthorizedPublisher" ? [caller, publisher] : [publisher, digest];
          expectRevert(result, outcome, args);
        }

        for (const [checkedDigest, model] of modelByDigest) {
          for (const account of accounts) {
            const actual = await read("getRegistration", [account, checkedDigest], step);
            assert.deepEqual(actual, model.get(account) ?? absent, `record ${account}/${checkedDigest}`);
          }
          const expectedOrder = [...model.keys()];
          for (let offset = 0; offset <= expectedOrder.length; offset += 2) {
            const page = await read("getPublishers", [checkedDigest, offset, 2], step);
            assert.deepEqual(page, [expectedOrder.slice(offset, offset + 2), BigInt(model.size)],
              `page ${offset}/${checkedDigest}`);
          }
        }
      } catch (error) {
        throw new Error(`step ${step}, ${outcome}, caller ${caller}, publisher ${publisher}, digest ${digest}`,
          { cause: error });
      }
    }

    assert.deepEqual([...outcomes.keys()].sort(), [
      "AlreadyRegistered", "AlreadyRevoked", "Registered", "RegistrationNotFound",
      "Revoked", "UnauthorizedPublisher",
    ].sort());
    t.diagnostic(`${steps} operations; ${[...outcomes].sort()
      .map(([outcome, count]) => `${outcome}=${count}`).join(", ")}`);
  });
}
