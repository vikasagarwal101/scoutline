import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const rename = fs.promises.rename;
fs.promises.rename = async (from, to) => {
  if (process.env.HOLD_PUBLICATION === "1" && String(to).endsWith(".json") &&
      path.dirname(String(to)) === path.join(process.env.SCOUTLINE_CACHE_DIR, "cache")) {
    await fs.promises.writeFile(process.env.MARKER, String(from));
    while (true) {
      try { await fs.promises.access(process.env.RELEASE); break; } catch { await delay(20); }
    }
  }
  try { return await rename(from, to); } catch (error) {
    if (["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) &&
        path.basename(String(to)) === "cache-write.lock" && process.env.CONTENTION_MARKER) {
      await fs.promises.writeFile(process.env.CONTENTION_MARKER, "waiting");
    }
    throw error;
  }
};
globalThis.fetch = async (url, init) => {
  if (String(url) !== "https://api.tavily.com/search" || init?.method !== "POST") throw new Error("Unexpected network request");
  return Response.json({ results: [{ url: "https://example.test/synthetic", title: "Synthetic result", content: "Synthetic content" }] });
};
