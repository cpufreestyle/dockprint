import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Interface, hexlify } from "ethers";
import { buildRegistry } from "./build-registry.mjs";
import { deployLocalRegistry, localBlock } from "./local-registry.mjs";

const publisher = "0x1111111111111111111111111111111111111111";
const reader = "0x2222222222222222222222222222222222222222";
const digest = `0x${createHash("sha256").update("abc").digest("hex")}`;
const registration = localBlock(2n, 1_800_000_012n);
const revocation = localBlock(3n, 1_800_000_024n);
const artifact = buildRegistry();
const registry = new Interface(artifact.abi);

console.log("LOCAL EVM SMOKE | Synthetic inputs | No network or wallet");
const { address, read, send } = await deployLocalRegistry({
  artifact,
  deployer: publisher,
  reader,
  initialBlock: localBlock(1n, 1_800_000_000n),
});
console.log("PASS deployed registry bytecode locally and matched its compiled runtime");

const record = [publisher, digest];
assert.deepEqual(await read("protocolVersion", []), [1n]);
assert.deepEqual(await read("getRegistration", record), [0n, 0n, 0n, 0n, 0n]);
console.log("PASS read protocol version 1 and absent status 0");

function checkEvent(result, name, timestamp) {
  assert.equal(result.exceptionError, undefined);
  assert.equal(result.logs?.length, 1);
  const [emitter, topics, data] = result.logs[0];
  assert.equal(hexlify(emitter), address);
  const event = registry.parseLog({ topics: topics.map(hexlify), data: hexlify(data) });
  assert.equal(event?.name, name);
  assert.deepEqual(event.args.toArray(), [publisher, digest, timestamp]);
  return event.name;
}

const registered = await send("register", [digest], publisher, { block: registration });
const registeredEvent = checkEvent(registered, "Registered", registration.header.timestamp);
const active = await read("getRegistration", record, registration);
assert.deepEqual(active, [1n, registration.header.timestamp, 0n, registration.header.number, 0n]);
console.log(`PASS registered with status ${active[0]} and ${registeredEvent} at local block ${active[3]}`);

const revoked = await send("revoke", record, publisher, { block: revocation });
const revokedEvent = checkEvent(revoked, "Revoked", revocation.header.timestamp);
const history = await read("getRegistration", record, revocation);
assert.deepEqual(history, [2n, active[1], revocation.header.timestamp, active[3], revocation.header.number]);
assert.deepEqual(await read("getPublishers", [digest, 0, 1], revocation), [[publisher], 1n]);
assert.equal(checkEvent(registered, "Registered", active[1]), registeredEvent);
console.log(`PASS revoked with status ${history[0]} and ${revokedEvent} at local block ${history[4]}`);
console.log(`PASS retained registration block ${history[3]}, publisher index, and both execution logs`);
