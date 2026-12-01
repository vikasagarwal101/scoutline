import * as fs from "node:fs";
import os from "node:os";

/** Optional explicitly owned ext4 fixture; default stays within the test tmpdir. */
export function batchOutputFixtureRoot() {
  return process.env.SCOUTLINE_TEST_OUTPUT_ROOT || os.tmpdir();
}

/** Independently identify ext4 for tests that require successful output staging. */
export function isExt4OutputFixture(dir) {
  if (process.platform !== "linux") return false;
  let fd;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    const info = fs.readFileSync(`/proc/self/fdinfo/${fd}`, "utf8");
    const id = /^mnt_id:\s*(\d+)\s*$/m.exec(info)?.[1];
    if (id === undefined || fs.statfsSync(dir, { bigint: true }).type !== 0xef53n) return false;
    const lines = fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").filter((line) => line.startsWith(id + " "));
    return lines.length === 1 && lines[0].split(" - ")[1]?.split(" ")[0] === "ext4";
  } catch { return false; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
