/**
 * GitHub #600 — the science reroute notices redact the invocation's
 * configured literals, in parity with the fan-out arm notice (#454).
 *
 * Every row drives the compiled `main()` dispatcher with the hermetic deps
 * and synthetic science descriptors. The failing arm's error echoes a
 * configured literal (the `OPENALEX_API_KEY` value, shape-inert so only the
 * configured-literal pass can account for a replacement). No live supplier,
 * credential, or network call is involved.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../dist/index.js";
import { ApiError } from "../dist/lib/errors.js";
import { hermeticMainDeps } from "./helpers/hermetic-main.js";

const D5_ARM_ORDER = ["openalex", "arxiv", "crossref", "pubmed", "europepmc"];

/**
 * Fake science supplier double (science-fanout-merge.test.js idiom,
 * extended with per-arm invoke counters and mutable works).
 */
function makeScienceDescriptor(id, opts = {}) {
  const calls = { search: [], get: [] };
  const descriptor = {
    id,
    isConfigured: () => opts.configured?.() ?? true,
    capabilities: () => new Set(opts.caps ?? ["science.search", "science.get"]),
    create() {
      return {
        id,
        science: {
          search: {
            validate() {},
            cacheIdentity: (request) => ({
              supplier: id,
              capability: "science.search",
              credentialFingerprint: "",
              request,
            }),
            async invoke(request, signal) {
              calls.search.push({ request, signal });
              if (opts.searchThrows !== undefined) throw opts.searchThrows;
              if (opts.search !== undefined)
                return opts.search(request, signal, calls.search.length);
              return opts.searchWorks !== undefined
                ? opts.searchWorks(request)
                : [{ title: `search-from-${id}`, url: `https://example.org/${id}` }];
            },
          },
          get: {
            validate() {},
            cacheIdentity: (request) => ({
              supplier: id,
              capability: "science.get",
              credentialFingerprint: "",
              request,
            }),
            async invoke(request, signal) {
              calls.get.push({ request, signal });
              if (opts.getThrows !== undefined) throw opts.getThrows;
              if (opts.get !== undefined) return opts.get(request, signal, calls.get.length);
              return (
                opts.getWork?.(request) ?? {
                  title: `work-from-${id}`,
                  url: `https://example.org/${id}/work`,
                }
              );
            },
          },
        },
      };
    },
    credentialEnvVars: opts.credentialEnvVars ?? [],
  };
  return { descriptor, calls };
}

function scienceFive(perIdOpts = {}) {
  const byId = {};
  const descriptors = [];
  for (const id of D5_ARM_ORDER) {
    const made = makeScienceDescriptor(id, perIdOpts[id] ?? {});
    byId[id] = made;
    descriptors.push(made.descriptor);
  }
  return { descriptors, byId };
}

function makeInvocation() {
  const stdout = [];
  const stderr = [];
  return {
    adapter: {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    },
    stdout,
    stderr,
  };
}

/**
 * In-memory ResponseCache that APPLIES the decoder on read (mirrors
 * defaultResponseCache's readCache semantics: decoder null = miss).
 * The hermetic default double returns raw values; cache-decode
 * behavior needs this honest twin.
 */
function createDecodingCache() {
  const store = new Map();
  return {
    store,
    async get(key, decoder) {
      if (!store.has(key)) return null;
      const raw = store.get(key);
      return decoder ? decoder(raw) : raw;
    },
    async set(key, value) {
      store.set(key, value);
    },
  };
}

const LITERAL = "synth600literal4c7e1b";
const DIAGNOSTIC = `openalex upstream 503 for key ${LITERAL} (trace q-600)`;
const REDACTED = "openalex upstream 503 for key [REDACTED] (trace q-600)";

async function runMain(argv, { descriptors, dir, scienceCache }) {
  const { adapter, stderr } = makeInvocation();
  const status = await main(argv, {
    ...hermeticMainDeps({
      invocation: adapter,
      env: {
        SCOUTLINE_ARTIFACTS_DIR: dir,
        SCOUTLINE_CONFIG_DIR: dir,
        OPENALEX_API_KEY: LITERAL,
      },
      providerDescriptors: descriptors,
      ...(scienceCache !== undefined ? { scienceCache } : {}),
    }),
  });
  return { status, stderr: stderr.map((line) => line.replace(/\n$/, "")).join("\n") };
}

function arms(overrides = {}) {
  return scienceFive({
    openalex: {
      credentialEnvVars: ["OPENALEX_API_KEY"],
      searchThrows: new ApiError(DIAGNOSTIC, 503),
      getThrows: new ApiError(DIAGNOSTIC, 503),
    },
    ...overrides,
  }).descriptors;
}

function noticeLines(stderr, needle) {
  return stderr.split("\n").filter((line) => line.includes(needle));
}

async function inTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "scoutline-sci-600-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("science: reroute notices redact the invocation's literals (#600)", () => {
  it("pinned search reroute (live serving arm): the failed arm's error is redacted", async () => {
    await inTempDir(async (dir) => {
      const r = await runMain(["science", "search", "q600", "--provider", "openalex", "--no-cache"], {
        descriptors: arms(),
        dir,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepStrictEqual(noticeLines(r.stderr, "rerouting to"), [
        `scoutline: openalex search failed (${REDACTED}) — rerouting to arxiv.`,
      ]);
      assert.ok(!r.stderr.includes(LITERAL), "literal absent from stderr");
    });
  });

  it("pinned search reroute (cache-served arm): the disclosed failure is redacted", async () => {
    await inTempDir(async (dir) => {
      const cache = createDecodingCache();
      // #629: both reroute branches print the same notice, so one descriptor
      // set across both runs is what lets the row see the cache-served second.
      const { descriptors, byId } = scienceFive({
        openalex: {
          credentialEnvVars: ["OPENALEX_API_KEY"],
          searchThrows: new ApiError(DIAGNOSTIC, 503),
          getThrows: new ApiError(DIAGNOSTIC, 503),
        },
      });
      const first = await runMain(["science", "search", "q600", "--provider", "openalex"], {
        descriptors,
        dir,
        scienceCache: cache,
      });
      assert.equal(first.status, 0, first.stderr);
      const second = await runMain(["science", "search", "q600", "--provider", "openalex"], {
        descriptors,
        dir,
        scienceCache: cache,
      });
      assert.equal(second.status, 0, second.stderr);
      assert.deepStrictEqual(noticeLines(second.stderr, "rerouting to"), [
        `scoutline: openalex search failed (${REDACTED}) — rerouting to arxiv.`,
      ]);
      assert.ok(!second.stderr.includes(LITERAL), "literal absent from stderr");
      assert.equal(
        byId.arxiv.calls.search.length,
        1,
        "arxiv invoked once across both runs: the second run was served from the cache",
      );
    });
  });

  it("a reroute arm that also fails: its own error is redacted in the 'dropped' notice", async () => {
    await inTempDir(async (dir) => {
      const r = await runMain(["science", "search", "q600", "--provider", "openalex", "--no-cache"], {
        descriptors: arms({
          arxiv: { searchThrows: new ApiError(`arxiv 503 echoing ${LITERAL} (trace q-600)`, 503) },
        }),
        dir,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepStrictEqual(noticeLines(r.stderr, "dropped from this reroute walk"), [
        "scoutline: arxiv search failed (arxiv 503 echoing [REDACTED] (trace q-600)) — dropped from this reroute walk.",
      ]);
      assert.ok(!r.stderr.includes(LITERAL), "literal absent from stderr");
    });
  });

  it("get reroute: the failed arm's error is redacted", async () => {
    await inTempDir(async (dir) => {
      const r = await runMain(["science", "get", "10.1038/nature12373", "--no-cache"], {
        descriptors: arms(),
        dir,
      });
      assert.equal(r.status, 0, r.stderr);
      assert.deepStrictEqual(noticeLines(r.stderr, "rerouting to"), [
        `scoutline: openalex get failed (${REDACTED}) — rerouting to crossref.`,
      ]);
      assert.ok(!r.stderr.includes(LITERAL), "literal absent from stderr");
    });
  });

  it("control: with the literal not configured, the message is preserved verbatim", async () => {
    await inTempDir(async (dir) => {
      const { descriptors } = scienceFive({
        openalex: { getThrows: new ApiError(DIAGNOSTIC, 503) },
      });
      const { adapter, stderr } = makeInvocation();
      const status = await main(["science", "get", "10.1038/nature12373", "--no-cache"], {
        ...hermeticMainDeps({
          invocation: adapter,
          env: { SCOUTLINE_ARTIFACTS_DIR: dir, SCOUTLINE_CONFIG_DIR: dir },
          providerDescriptors: descriptors,
        }),
      });
      assert.equal(status, 0, stderr.join(""));
      assert.ok(stderr.join("").includes(LITERAL), "nothing configured, nothing redacted");
    });
  });
});
