const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");

assert(process.argv[2], "Pass the directory containing the pinned review tools.");
const requireTool = createRequire(path.resolve(process.argv[2], "package.json"));
const solc = requireTool("solc");
const { Interface } = requireTool("ethers");
const abi = require("./abi.json");

const sourceName = "IDockprintRegistryV1.sol";
const contractName = "IDockprintRegistryV1";
const compilation = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: {
    [sourceName]: {
      content: readFileSync(path.join(__dirname, sourceName), "utf8"),
    },
  },
  settings: { outputSelection: { "*": { "*": ["abi"] } } },
})));

assert.deepEqual(compilation.errors ?? [], []);
assert.deepEqual(compilation.contracts[sourceName][contractName].abi, abi);
console.log(`PASS ABI matches Solidity ${solc.version()} (${abi.length} entries)`);

const registry = new Interface(abi);
const publisher = "0x1111111111111111111111111111111111111111";
const otherPublisher = "0x2222222222222222222222222222222222222222";
const digest =
  "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const leadingZeroDigest =
  "0x00bc4b668ccce3ae825dbc18d6ff1dcdd9ec14b284c4f161fa5cfbb2d5069534";
const zeroDigest = "0x" + "00".repeat(32);

assert.equal("0x" + createHash("sha256").update("abc").digest("hex"), digest);
assert.equal(
  "0x" + createHash("sha256").update(Buffer.from([0x00, 0x5c])).digest("hex"),
  leadingZeroDigest,
);
for (const value of [digest, leadingZeroDigest, zeroDigest]) {
  const data = registry.encodeFunctionData("register", [value]);
  assert.equal(data.slice(10), value.slice(2));
  assert.deepEqual([...registry.decodeFunctionData("register", data)], [value]);
}
const revokeArgs = [publisher, leadingZeroDigest];
const revokeData = registry.encodeFunctionData("revoke", revokeArgs);
assert.deepEqual([...registry.decodeFunctionData("revoke", revokeData)], revokeArgs);
console.log("PASS SHA-256 vectors and register/revoke calldata preserve all 32 bytes");

function roundTripRead(name, values) {
  const data = registry.encodeFunctionResult(name, values);
  return registry.decodeFunctionResult(name, data).toArray(true);
}

assert.deepEqual(roundTripRead("protocolVersion", [1n]), [1n]);
for (const record of [
  [0n, 0n, 0n, 0n, 0n],
  [1n, 101n, 0n, 10n, 0n],
  [2n, 101n, 102n, 10n, 11n],
]) {
  assert.deepEqual(roundTripRead("getRegistration", record), record);
}
assert.deepEqual(roundTripRead("getPublishers", [[], 0n]), [[], 0n]);
assert.deepEqual(
  roundTripRead("getPublishers", [[otherPublisher], 2n]),
  [[otherPublisher], 2n],
);
console.log("PASS version, three registration tuples, and publisher pages round-trip");

for (const [name, timestamp] of [["Registered", 101n], ["Revoked", 102n]]) {
  const event = registry.getEvent(name);
  const log = registry.encodeEventLog(event, [publisher, digest, timestamp]);
  const publisherTopic = "0x" + publisher.slice(2).padStart(64, "0");
  assert.deepEqual(log.topics, [event.topicHash, publisherTopic, digest]);
  const parsed = registry.parseLog(log);
  assert.equal(parsed.name, name);
  assert.deepEqual([...parsed.args], [publisher, digest, timestamp]);
}

for (const [name, args] of [
  ["AlreadyRegistered", [publisher, digest]],
  ["UnauthorizedPublisher", [otherPublisher, publisher]],
  ["RegistrationNotFound", [publisher, digest]],
  ["AlreadyRevoked", [publisher, digest]],
  ["InvalidPageSize", [101n]],
]) {
  const parsed = registry.parseError(registry.encodeErrorResult(name, args));
  assert.equal(parsed.name, name);
  assert.deepEqual([...parsed.args], args);
}
console.log("PASS two indexed event layouts and five custom-error payloads");

const { createRecordIdentity } = require("./record-identity.cjs");
const identity = createRecordIdentity(requireTool("ethers"));

const recordRef = {
  scheme: "v1",
  chainId: 400n,
  registry: publisher,
  publisher: otherPublisher,
  digest,
};
const recordKey =
  "0x810df223daef9e36a59527eb2e3b429c493c816ad2efb7380493264af80398b5";
const recordUri =
  `dockprint://v1/record/400/${publisher}/${otherPublisher}/${digest}/${recordKey}`;

assert.equal(identity.deriveKey(recordRef), recordKey);
assert.equal(identity.buildUri(recordRef), recordUri);
assert.deepEqual(identity.parseUri(recordUri), { ref: recordRef, key: recordKey });
assert.deepEqual(identity.verifyUri(recordUri), {
  ok: true,
  link: { uri: recordUri, ref: recordRef, key: recordKey },
});
assert.equal(
  identity.deriveKey({ ...recordRef, chainId: 401n }) === recordKey,
  false,
);
assert.equal(
  identity.deriveKey({ ...recordRef, registry: otherPublisher }) === recordKey,
  false,
);
assert.equal(
  identity.deriveKey({
    ...recordRef,
    registry: `0x${publisher.slice(2).toUpperCase()}`,
  }),
  recordKey,
);
console.log("PASS record identity key derivation, URI round-trip and address casing");

const tamperedUri = recordUri.replace(digest, leadingZeroDigest);
assert.deepEqual(identity.verifyUri(tamperedUri), {
  ok: false,
  problem: "key-mismatch",
});
assert.deepEqual(
  identity.verifyUri(recordUri.replace("v1/record", "v0.1/record")),
  { ok: false, problem: "unsupported-scheme" },
);
assert.deepEqual(identity.verifyUri("dockprint://v1/record/400"), {
  ok: false,
  problem: "malformed",
});
assert.equal(identity.parseUri(recordUri.replace("v1/record", "v0.1/record")), null);
console.log("PASS tampered, unsupported and malformed link rejection");
