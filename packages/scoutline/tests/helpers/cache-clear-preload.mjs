import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const rename = fs.promises.rename;
const open = fs.promises.open;
fs.promises.open = async (...args) => {
  try { return await open(...args); } catch (error) {
    if (error.code === "EEXIST" && path.basename(String(args[0])) === "cache-write.lock" && process.env.CONTENTION_MARKER) {
      await fs.promises.writeFile(process.env.CONTENTION_MARKER, "waiting");
    }
    throw error;
  }
};
fs.promises.rename = async (from, to) => {
  if (process.env.HOLD_PUBLICATION === "1" && path.dirname(String(to)) === path.join(process.env.SCOUTLINE_CACHE_DIR, "cache")) {
    await fs.promises.writeFile(process.env.MARKER, String(from));
    while (true) {
      try { await fs.promises.access(process.env.RELEASE); break; } catch { await delay(20); }
    }
  }
  return rename(from, to);
};
globalThis.fetch = async (url, init) => {
  if (String(url) !== "https://api.tavily.com/search" || init?.method !== "POST") throw new Error("Unexpected network request");
  return Response.json({ results: [{ url: "https://example.test/synthetic", title: "Synthetic result", content: "Synthetic content" }] });
};
