"use strict";

// Reference implementation of the record identity defined by ADR 0004.
//
// The reference is the source of truth: a chain, a registry, a publisher and
// a digest. The key is a checksum over the ABI-encoded reference, and the
// URI is the transport form. The tooling is injected so the repository can
// pin the keccak implementation used by the proposal checks.

const RECORD_SCHEME = "v1";
const MAX_UINT256 = (1n << 256n) - 1n;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const DIGEST_PATTERN = /^0x[0-9a-f]{64}$/;
const KEY_PATTERN = /^0x[0-9a-f]{64}$/;
const URI_PATTERN = /^dockprint:\/\/([^/]+)\/record\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/;

function isAddress(value) {
  return typeof value === "string" && ADDRESS_PATTERN.test(value);
}

function isDigest(value) {
  return typeof value === "string" && DIGEST_PATTERN.test(value);
}

function normalizeAddress(value) {
  return value.toLowerCase();
}

function createRecordIdentity(ethers) {
  const { keccak256, AbiCoder } = ethers;
  const coder = AbiCoder.default ?? new AbiCoder();

  function encodeRef(ref) {
    if (!ref || ref.scheme !== RECORD_SCHEME) throw new TypeError("Unsupported record scheme.");
    if (typeof ref.chainId !== "bigint" || ref.chainId < 0n || ref.chainId > MAX_UINT256) {
      throw new TypeError("The chain id must be a uint256.");
    }
    if (!isAddress(ref.registry) || !isAddress(ref.publisher)) {
      throw new TypeError("The registry and publisher must be EVM addresses.");
    }
    if (!isDigest(ref.digest)) throw new TypeError("The digest must be 32 lowercase hex bytes.");
    return coder.encode(
      ["uint256", "address", "address", "bytes32"],
      [
        ref.chainId,
        normalizeAddress(ref.registry),
        normalizeAddress(ref.publisher),
        ref.digest,
      ],
    );
  }

  function deriveKey(ref) {
    return keccak256(encodeRef(ref));
  }

  function buildUri(ref) {
    const key = deriveKey(ref);
    return [
      "dockprint://",
      RECORD_SCHEME,
      "/record/",
      ref.chainId.toString(),
      "/",
      normalizeAddress(ref.registry),
      "/",
      normalizeAddress(ref.publisher),
      "/",
      ref.digest,
      "/",
      key,
    ].join("");
  }

  function parseUri(uri) {
    const match = typeof uri === "string" ? URI_PATTERN.exec(uri) : null;
    if (!match || match[1] !== RECORD_SCHEME) return null;
    const [, , chainId, registry, publisher, digest, key] = match;
    if (!/^\d+$/.test(chainId)) return null;
    const chain = BigInt(chainId);
    if (chain > MAX_UINT256) return null;
    if (!isAddress(registry) || !isAddress(publisher)) return null;
    if (!isDigest(digest) || !KEY_PATTERN.test(key)) return null;
    return {
      ref: {
        scheme: RECORD_SCHEME,
        chainId: chain,
        registry: normalizeAddress(registry),
        publisher: normalizeAddress(publisher),
        digest,
      },
      key,
    };
  }

  function verifyUri(uri) {
    const match = typeof uri === "string" ? URI_PATTERN.exec(uri) : null;
    if (!match) return { ok: false, problem: "malformed" };
    if (match[1] !== RECORD_SCHEME) return { ok: false, problem: "unsupported-scheme" };
    const parsed = parseUri(uri);
    if (!parsed) return { ok: false, problem: "malformed" };
    if (deriveKey(parsed.ref) !== parsed.key) return { ok: false, problem: "key-mismatch" };
    return { ok: true, link: { uri, ref: parsed.ref, key: parsed.key } };
  }

  return { encodeRef, deriveKey, buildUri, parseUri, verifyUri };
}

module.exports = {
  RECORD_SCHEME,
  createRecordIdentity,
  isAddress,
  isDigest,
  normalizeAddress,
};
