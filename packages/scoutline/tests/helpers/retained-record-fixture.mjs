import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Register only roots this suite created. Attempt every removal and fail
// visibly if any owned root cannot be removed.
export function ownedTempRoots(suite, prefix) {
  const roots = new Set();
  suite.after(async () => {
    const failures = [];
    for (const root of [...roots]) {
      try {
        await fs.rm(root, { recursive: true, force: true });
        roots.delete(root);
      } catch (error) {
        failures.push(`${root}: ${error.message}`);
      }
    }
    if (failures.length > 0) {
      assert.fail(`temp-root cleanup failed: ${failures.join("; ")}`);
    }
  });
  return async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    roots.add(root);
    return root;
  };
}

async function regularFileBytes(dir, statMethod) {
  let bytes = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += await regularFileBytes(file, statMethod);
    else if (entry.isFile()) bytes += (await fs[statMethod](file)).size;
  }
  return bytes;
}

export const statTreeBytes = (dir) => regularFileBytes(dir, "stat");
export const lstatTreeBytes = (dir) => regularFileBytes(dir, "lstat");

// Read-only check of the approved fixed frame, independent of the private parser.
// A pending 8192-byte file (or its hash-derived name) is never ACK authority.
export function validateSealedReceipt(bytes, marker) {
  assert.equal(bytes.length, 8192, "receipt allocation changed");
  const paddedJson = (slot) => {
    const end = slot.indexOf(0);
    assert.ok(end > 0, "receipt is not sealed JSON");
    assert.ok(slot.subarray(end).every((byte) => byte === 0), "nonzero frame padding");
    return JSON.parse(slot.subarray(0, end).toString("utf8"));
  };
  assert.deepEqual(paddedJson(bytes.subarray(0, 2048)), {
    schemaVersion: 1, kind: "ack-recovery", roundId: marker.roundId,
    priorOwner: marker.ownerId, revisionBase: marker.revisionBase, reserveBytes: 8192,
  }, "receipt header must match the exact interrupted tuple");
  const seal = paddedJson(bytes.subarray(6144, 6272));
  assert.deepEqual(Object.keys(seal).sort(), ["bytes", "digest"]);
  assert.ok(Number.isInteger(seal.bytes) && seal.bytes > 0 && seal.bytes <= 4096);
  const payload = bytes.subarray(2048, 2048 + seal.bytes);
  assert.equal(createHash("sha256").update(payload).digest("hex"), seal.digest, "receipt seal checksum");
  const receipt = JSON.parse(payload.toString("utf8"));
  assert.deepEqual(Object.keys(receipt).sort(), ["at", "kind", "priorOwner", "publicationState", "remoteWork", "revisionBase", "roundId", "schemaVersion", "work"]);
  assert.deepEqual({ ...receipt, at: 0 }, {
    schemaVersion: 2, kind: "acknowledge-interrupted", publicationState: "unpublished",
    work: { schemaVersion: 1, measured: null, status: null, settledAt: null, unavailableReason: "unsettled" }, roundId: marker.roundId,
    priorOwner: marker.ownerId, revisionBase: marker.revisionBase, at: 0, remoteWork: "unknown",
  }, "receipt payload must match the exact interrupted tuple");
  assert.ok(Number.isFinite(receipt.at) && receipt.at >= 0);
}

export function receiptName(marker) {
  const tuple = JSON.stringify([marker.roundId, marker.ownerId, marker.revisionBase]);
  return `ack-${createHash("sha256").update(tuple).digest("hex")}.record`;
}
