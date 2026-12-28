/**
 * T3a — Wizard: fresh onboarding.
 *
 * Acceptance gates (T3a ticket):
 *   - Fresh-onboarding happy path (multi-provider) writes a valid
 *     config.json (0600, atomic) via writeConfig.
 *   - Validation classification: key-problem (AuthError/ApiError) →
 *     reject + re-prompt (never advances on a key-problem);
 *     NetworkError → save-unverified; credit-cost disclosure shown
 *     before any paid probe.
 *   - Checklist equal-weight (no canonical pre-checks).
 *   - Candidate key in ephemeral env only; process.env never mutated.
 *   - Atomic write: cancel mid-flow writes nothing (no partial config).
 *   - Zero-provider confirmation: default No → back to checklist;
 *     Yes → minimal config + pointer to `init` later.
 *   - Registration link renders BOTH a terminal hyperlink AND the
 *     literal URL text (so captured / non-hyperlink output stays
 *     usable).
 *   - Hermeticity: the wizard runs through injected prompts/store/
 *     descriptors/clock/TTY — no real TTY, no real config-root I/O.
 *
 * Live diagnostics is OUT of scope here; tests inject fake descriptors
 * whose `create()` returns an Adapter whose `diagnostics.invoke` is
 * scripted per test. The wizard calls the capability directly.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import * as fs from "node:fs/promises";

import { main } from "../dist/index.js";
import { handleInitWithHelp as runInitWithHelp, INIT_HELP } from "../dist/commands/init.js";
async function handleInitWithHelp(args, deps) {
  const result = await runInitWithHelp(args, deps);
  deps.prompts.assertJudgeScripted?.();
  return result;
}
import { AuthError, ApiError, NetworkError } from "../dist/lib/errors.js";
import { withTempDir } from "./helpers/temp-dir.js";
import { useTempConfigDir } from "./helpers/config-dir-pin.js";

useTempConfigDir();

it("preserves a real handler throw instead of the secondary judge guard error", async () => {
  const primary = new Error("help output failed");
  const secondary = new Error("judge guard failed");
  let guardCalls = 0;
  await assert.rejects(() => handleInitWithHelp(["--help"], {
    prompts: { assertJudgeScripted: () => { guardCalls += 1; throw secondary; } },
    writeStdout: () => { throw primary; },
  }), (error) => error === primary);
  assert.equal(guardCalls, 0);
});

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

/**
 * Fake provider descriptor whose diagnostics.invoke is driven by the
 * scripted `behaviour`. Records every invoke so tests can assert the
 * "one attempt per provider" contract. The descriptor advertises
 * diagnostics + search so capabilities() returns a non-empty set.
 */
function makeFakeDescriptor({
  id = "zai",
  credentialEnvVars = ["Z_AI_API_KEY"],
  behaviour = "resolve",
  canonicalEnvVar,
}) {
  canonicalEnvVar = canonicalEnvVar || credentialEnvVars[0];
  const invokes = [];
  const descriptor = {
    id,
    credentialEnvVars,
    isConfigured: (env) => {
      const v = env[canonicalEnvVar];
      return typeof v === "string" && v.trim().length > 0;
    },
    capabilities: () => new Set(["search", "diagnostics"]),
    create: ({ env }) => {
      return {
        id,
        diagnostics: {
          async invoke({ probe }) {
            invokes.push({ probe, env });
            if (typeof behaviour === "function") return behaviour(env);
            if (behaviour === "resolve") return undefined;
            if (behaviour === "auth") throw new AuthError("invalid key", canonicalEnvVar);
            if (behaviour === "api") throw new ApiError("provider error", 500);
            if (behaviour === "network") throw new NetworkError("connection refused");
            throw new Error("unknown behaviour: " + behaviour);
          },
        },
      };
    },
  };
  return { descriptor, invokes };
}

/**
 * In-memory InitConfigStore double. Backed by a Map keyed by the
 * options.filePath the wizard passes through. `inspect` returns
 * `absent` until the first `write`; tests can pre-seed via the
 * `initial` constructor arg.
 */
function createFakeConfigStore({ initial = null } = {}) {
  let stored = initial;
  const writes = [];
  return {
    async inspect() {
      if (!stored) return { status: "absent", filePath: "/tmp/fake-config.json" };
      return {
        status: "valid",
        filePath: "/tmp/fake-config.json",
        config: stored,
        warnings: [],
      };
    },
    async write(config, options) {
      writes.push({ config, options });
      stored = config;
    },
    getConfig: () => stored,
    getWrites: () => writes,
  };
}

/**
 * Scripted InitPrompts double. Each prompt method pops the next queued
 * answer of its kind. If the queue is empty, throws so a test that
 * under-scripts fails loudly rather than hanging.
 *
 * `cancelKind` throws on the NEXT queued answer of that kind, simulating
 * Ctrl+C / EOF mid-flow.
 */
function createScriptedPrompts() {
  const queue = {
    checkbox: [],
    select: [],
    confirm: [],
    password: [],
    input: [],
  };
  const calls = {
    checkbox: [],
    select: [],
    confirm: [],
    password: [],
    input: [],
  };
  const prompts = {
    async checkbox(message, choices) {
      calls.checkbox.push({ message, choices });
      if (queue.checkbox.length === 0) {
        throw new Error("scripted checkbox queue exhausted: " + message);
      }
      const { answer, cancel } = queue.checkbox.shift();
      if (cancel) throw new Error("cancel");
      return answer;
    },
    async select(message, choices) {
      calls.select.push({ message, choices });
      if (queue.select.length === 0) {
        if (message.startsWith("Which judge access route")) calls.judgeExhausted = true;
        throw new Error("scripted select queue exhausted: " + message);
      }
      const { answer, cancel } = queue.select.shift();
      if (cancel) throw new Error("cancel");
      return answer;
    },
    async confirm(message, defaultYes) {
      calls.confirm.push({ message, defaultYes });
      if (queue.confirm.length === 0) {
        throw new Error("scripted confirm queue exhausted: " + message);
      }
      const { answer, cancel } = queue.confirm.shift();
      if (cancel) throw new Error("cancel");
      return answer;
    },
    async password(message) {
      calls.password.push({ message });
      if (queue.password.length === 0) {
        throw new Error("scripted password queue exhausted: " + message);
      }
      const { answer, cancel } = queue.password.shift();
      if (cancel) throw new Error("cancel");
      return answer;
    },
    async input(message) {
      calls.input.push({ message });
      if (queue.input.length === 0) {
        throw new Error("scripted input queue exhausted: " + message);
      }
      const { answer, cancel } = queue.input.shift();
      if (cancel) throw new Error("cancel");
      return answer;
    },
  };
  prompts.assertJudgeScripted = () => assert.notEqual(calls.judgeExhausted, true, "judge route prompt queue exhausted");
  return {
    prompts,
    calls,
    queueCheckbox(answer) {
      queue.checkbox.push({ answer });
    },
    queueSelect(answer) {
      queue.select.push({ answer });
    },
    queueConfirm(answer) {
      queue.confirm.push({ answer });
    },
    queuePassword(answer) {
      queue.password.push({ answer });
    },
    queueCheckboxCancel() {
      queue.checkbox.push({ cancel: true });
    },
    queueSelectCancel() {
      queue.select.push({ cancel: true });
    },
    queueConfirmCancel() {
      queue.confirm.push({ cancel: true });
    },
    queuePasswordCancel() {
      queue.password.push({ cancel: true });
    },
    queueInput(answer) {
      queue.input.push({ answer });
    },
    queueInputCancel() {
      queue.input.push({ cancel: true });
    },
  };
}

/** Build a default InitDependencies bag for tests. */
function createInitDeps({
  descriptors,
  prompts,
  configStore,
  env = {},
  now = () => 1_700_000_000_000,
  stdinIsTTY = true,
  agentRegistrationRoots,
} = {}) {
  const stderrChunks = [];
  const stdoutChunks = [];
  return {
    deps: {
      descriptors,
      prompts,
      configStore,
      env,
      now,
      stdinIsTTY,
      writeStderr: (v) => stderrChunks.push(v),
      writeStdout: (v) => stdoutChunks.push(v),
      ...(agentRegistrationRoots !== undefined ? { agentRegistrationRoots } : {}),
    },
    stderrChunks,
    stdoutChunks,
  };
}

// ---------------------------------------------------------------------------
// --help short-circuit
// ---------------------------------------------------------------------------

describe("init --help: stdout-only, exit 0", () => {
  it("writes INIT_HELP to stdout and returns 0", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore();
    const { deps, stdoutChunks, stderrChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });
    const status = await handleInitWithHelp(["--help"], deps);

    assert.strictEqual(status, 0);
    assert.strictEqual(stderrChunks.length, 0);
    assert.strictEqual(stdoutChunks.length, 1);
    // T3b: the PREVIEW caveat is dropped — the wizard is now complete.
    assert.ok(!/PREVIEW/.test(stdoutChunks[0]), "INIT_HELP must not carry the PREVIEW caveat");
    assert.match(stdoutChunks[0], /Interactive onboarding wizard/i);
    assert.match(stdoutChunks[0], /re-config menu/i);
    // No config interaction on --help.
    assert.strictEqual(store.getWrites().length, 0);
  });

  it("INIT_HELP constant matches the help text exactly", () => {
    assert.ok(!/PREVIEW/.test(INIT_HELP), "PREVIEW caveat must be gone in T3b");
    assert.match(INIT_HELP, /mode 0600/);
    assert.match(INIT_HELP, /corrupt/i);
    assert.match(INIT_HELP, /non-interactive terminals/i);
  });
});

// ---------------------------------------------------------------------------
// Non-TTY graceful guard
// ---------------------------------------------------------------------------

describe("init non-TTY refuse: formal refuse before any prompt, exit 1", () => {
  it("refuses to enter the interactive flow when stdin is not a TTY", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore();
    const { deps, stderrChunks, stdoutChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
      stdinIsTTY: false,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 1);
    assert.strictEqual(stdoutChunks.length, 0);
    // T3b: the formal refuse points at env vars + init; no longer
    // mentions a "follow-up release".
    const joined = stderrChunks.join("");
    assert.match(joined, /interactive terminal/i);
    assert.match(joined, /environment variables/i);
    assert.ok(!/follow-up release/i.test(joined), "formal refuse must not mention follow-up");
    // The wizard must not touch the store under the non-TTY refuse.
    assert.strictEqual(store.getWrites().length, 0);
  });

  it("non-TTY refuse surfaces detected env keys without leaking values", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore();
    const zai = makeFakeDescriptor({ id: "zai" });
    const { deps, stderrChunks } = createInitDeps({
      descriptors: [zai.descriptor],
      prompts: script.prompts,
      configStore: store,
      stdinIsTTY: false,
      env: { Z_AI_API_KEY: "secret-do-not-leak" },
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 1);
    const joined = stderrChunks.join("");
    assert.match(joined, /Detected env keys.*Z_AI_API_KEY/);
    assert.ok(!joined.includes("secret-do-not-leak"), "key value must not leak in refuse");
  });

  it("non-TTY refuse detects a legacy SERPAPI_API_KEY-only environment for searchapi", async () => {
    // Teeth for envAliases: ["SERPAPI_API_KEY"] — credentials accept the
    // legacy var, so the wizard's env detection must see it too.
    const script = createScriptedPrompts();
    const store = createFakeConfigStore();
    const searchapi = makeFakeDescriptor({
      id: "searchapi",
      credentialEnvVars: ["SEARCHAPI_API_KEY", "SERPAPI_API_KEY"],
    });
    const { deps, stderrChunks } = createInitDeps({
      descriptors: [searchapi.descriptor],
      prompts: script.prompts,
      configStore: store,
      stdinIsTTY: false,
      env: { SERPAPI_API_KEY: "legacy-secret-do-not-leak" },
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 1);
    const joined = stderrChunks.join("");
    assert.match(joined, /Detected env keys.*\$SERPAPI_API_KEY/);
    assert.ok(
      !joined.includes("legacy-secret-do-not-leak"),
      "legacy key value must not leak in refuse",
    );
  });
});

// ---------------------------------------------------------------------------
// Already-onboarded short-circuit
// ---------------------------------------------------------------------------

describe("init already-onboarded: re-config menu (T3b)", () => {
  it("when config holds an api key the wizard offers the re-config menu, not a deferral", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore({
      initial: { version: 1, providers: { zai: { apiKey: "prior-key" } } },
    });
    // The re-config menu's first select prompt — choose "cancel" so the
    // menu exits cleanly without further interaction.
    script.queueSelect("cancel");
    const { deps, stderrChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    // T3b: explicit "cancel" menu choice exits 0 (no changes made).
    assert.strictEqual(status, 0);
    const joined = stderrChunks.join("");
    assert.match(joined, /already set up/i);
    assert.ok(!/follow-up release/i.test(joined), "must not defer to a follow-up release");
    assert.strictEqual(store.getWrites().length, 0);
  });

  it("when config holds onboarded:true (no api key) the wizard still enters re-config", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore({
      initial: { version: 1, providers: { minimax: { onboarded: true } } },
    });
    script.queueSelect("cancel");
    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
  });

  it("when config is empty (no providers) the wizard enters the fresh flow", async () => {
    const script = createScriptedPrompts();
    // Queue an immediate cancel so the wizard exits cleanly without
    // driving the full fresh flow — we only need to prove it ENTERED
    // the flow (the cancel assertion is the witness).
    script.queueCheckboxCancel();
    const store = createFakeConfigStore({
      initial: { version: 1, providers: {} },
    });
    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 1);
    assert.strictEqual(store.getWrites().length, 0);
  });
});

// ---------------------------------------------------------------------------
// Fresh-onboarding happy path
// ---------------------------------------------------------------------------

describe("init fresh-onboarding happy path: multi-provider, atomic write", () => {
  it("writes a valid 0600 config for two verified providers", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      // Two fake descriptors: one free-probe (zai), one paid-probe (tavily).
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const tavily = makeFakeDescriptor({
        id: "tavily",
        credentialEnvVars: ["TAVILY_API_KEY"],
        behaviour: "resolve",
      });

      const script = createScriptedPrompts();
      // Select both providers in registry order.
      script.queueCheckbox(["zai", "tavily"]);
      // Z.AI per-provider flow: has-key Yes, password = zai-secret.
      script.queueConfirm(true);
      script.queuePassword("zai-secret");
      // Tavily per-provider flow: has-key Yes, password = tvly-secret.
      script.queueConfirm(true);
      script.queuePassword("tvly-secret");
      // Fallback preference: default Yes.
      script.queueConfirm(true);
      // Journal prompt: default Yes (T7).
      script.queueConfirm(true);
      // Fusion prompt: default Yes (T6).
      script.queueConfirm(true);

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stdoutChunks, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor, tavily.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);

      assert.strictEqual(status, 0);
      // One probe per provider — the "one attempt" contract.
      assert.strictEqual(zai.invokes.length, 1);
      assert.strictEqual(tavily.invokes.length, 1);
      // Atomic write landed on disk.
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written, {
        version: 1,
        fallbackEnabled: true,
        journal: true,
        fusion: "rrf",
        providers: {
          zai: {
            apiKey: "zai-secret",
            onboarded: true,
            verification: { status: "verified", checkedAt: 1_700_000_000_000 },
          },
          tavily: {
            apiKey: "tvly-secret",
            onboarded: true,
            verification: { status: "verified", checkedAt: 1_700_000_000_000 },
          },
        },
      });
      // Mode 0600 on POSIX.
      if (process.platform !== "win32") {
        assert.strictEqual((await fs.stat(filePath)).mode & 0o777, 0o600);
      }
      // Redaction: keys never reach stdout or stderr.
      const allOutput = stdoutChunks.join("") + stderrChunks.join("");
      assert.ok(!allOutput.includes("zai-secret"), "zai key leaked to output");
      assert.ok(!allOutput.includes("tvly-secret"), "tavily key leaked to output");
      // Summary line landed on stdout.
      assert.match(stdoutChunks[0], /Z\.AI \(zai\): verified/);
      assert.match(stdoutChunks[0], /Tavily \(tavily\): verified/);
      assert.match(stdoutChunks[0], /fallbackEnabled=true/);
    });
  });

  it("candidate key exists only in the ephemeral probe env (process.env never mutated)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("candidate-secret");

      // Single fallback confirm.
      script.queueConfirm(true);
      // Journal prompt (T7).
      script.queueConfirm(true);
      // Fusion prompt (T6).
      script.queueConfirm(true);

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const priorProcessKey = process.env.Z_AI_API_KEY;
      delete process.env.Z_AI_API_KEY;
      try {
        const { deps } = createInitDeps({
          descriptors: [zai.descriptor],
          prompts: script.prompts,
          configStore: store,
          env: { OTHER_VAR: "preserved" },
        });

        script.queueSelect(undefined); // Explicitly skip judge setup.
        const status = await handleInitWithHelp([], deps);
        assert.strictEqual(status, 0);

        // process.env stayed clean.
        assert.strictEqual(process.env.Z_AI_API_KEY, undefined);
        // Injected env was not mutated either.
        assert.strictEqual(deps.env.Z_AI_API_KEY, undefined);
        assert.strictEqual(deps.env.OTHER_VAR, "preserved");
        // The probe saw the candidate via the ephemeral view only.
        assert.strictEqual(zai.invokes[0].env.Z_AI_API_KEY, "candidate-secret");
      } finally {
        if (priorProcessKey !== undefined) process.env.Z_AI_API_KEY = priorProcessKey;
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Validation classification
// ---------------------------------------------------------------------------

describe("init validation classification: honest broad taxonomy", () => {
  it("AuthError rejects and re-prompts; verified on the second attempt", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      // First attempt throws AuthError; second resolves.
      let attempt = 0;
      const zai = makeFakeDescriptor({
        id: "zai",
        behaviour: () => {
          attempt += 1;
          if (attempt === 1) throw new AuthError("invalid key", "Z_AI_API_KEY");
          return undefined;
        },
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("wrong-secret");
      // After auth failure: re-prompt with another password.
      script.queuePassword("correct-secret");
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);

      assert.strictEqual(status, 0);
      // Exactly two probes — one auth failure + one verified.
      assert.strictEqual(zai.invokes.length, 2);
      // Written config carries the verified key (the second one).
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.providers.zai.apiKey, "correct-secret");
      assert.strictEqual(written.providers.zai.verification.status, "verified");
      // Honest classification surfaced in stderr.
      assert.match(stderrChunks.join(""), /key rejected/i);
      // The first (rejected) key never reached the file.
      const allOutput = stderrChunks.join("");
      assert.ok(!allOutput.includes("wrong-secret"));
    });
  });

  it("NetworkError offers save-unverified; Yes writes status unverified", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const tavily = makeFakeDescriptor({
        id: "tavily",
        credentialEnvVars: ["TAVILY_API_KEY"],
        behaviour: () => {
          throw new NetworkError("connection refused");
        },
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["tavily"]);
      script.queueConfirm(true); // has key
      script.queuePassword("tvly-maybe-good");
      // Network-error → offer save-unverified (default Yes).
      script.queueConfirm(true);
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [tavily.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);

      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.providers.tavily.apiKey, "tvly-maybe-good");
      assert.strictEqual(written.providers.tavily.verification.status, "unverified");
      assert.strictEqual(written.providers.tavily.verification.reason, "network-deferred");
      // Summary honestly labels the provider as unverified.
      assert.match(stdoutChunks[0], /Tavily \(tavily\): unverified/);
    });
  });

  it("NetworkError save-unverified declined → provider skipped, no key written", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const tavily = makeFakeDescriptor({
        id: "tavily",
        credentialEnvVars: ["TAVILY_API_KEY"],
        behaviour: () => {
          throw new NetworkError("offline");
        },
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["tavily"]);
      script.queueConfirm(true);
      script.queuePassword("tvly-maybe-good");
      script.queueConfirm(false); // decline save-unverified
      script.queueConfirm(true); // fallback default
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps } = createInitDeps({
        descriptors: [tavily.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
    });
  });

  it("ApiError is treated as a key-problem (reject + re-prompt), not network", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({
        id: "zai",
        behaviour: () => {
          throw new ApiError("upstream 500", 500);
        },
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("first-attempt");
      // After ApiError: re-prompt; user cancels via a second auth-failure
      // by entering another bad key, then we prove the wizard never
      // offered save-unverified (the path is auth-error, not network).
      script.queuePassword("second-attempt");
      // After the second ApiError the wizard re-prompts again; cancel.
      script.queuePasswordCancel();
      // fallback never reached.

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      // Cancel after re-prompt → exit 1, no write.
      assert.strictEqual(status, 1);
      // No config file ever written.
      await assert.rejects(fs.readFile(filePath, "utf8"));
      // Save-unverified was never offered for an ApiError.
      assert.ok(
        !/save the key as unverified/i.test(stderrChunks.join("")),
        "ApiError must not trigger save-unverified",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Credit-cost disclosure before paid-provider probe
// ---------------------------------------------------------------------------

describe("init credit-cost disclosure: shown before paid probes, absent for free", () => {
  it("Tavily probe discloses ~1 credit cost before validation", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const tavily = makeFakeDescriptor({
        id: "tavily",
        credentialEnvVars: ["TAVILY_API_KEY"],
        behaviour: "resolve",
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["tavily"]);
      script.queueConfirm(true);
      script.queuePassword("tvly-key");
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [tavily.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      // Disclosure line emitted to stderr BEFORE the probe.
      const joined = stderrChunks.join("");
      assert.match(joined, /Tavily: validating the key costs ~1 credit/i);
    });
  });

  it("Z.AI probe is free — no credit-cost line emitted", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("zai-key");
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const joined = stderrChunks.join("");
      assert.ok(!/~1 credit/i.test(joined), "free provider must not emit credit-cost line");
      // The "free" hint lives in the choice description (delivered via
      // the prompt seam, not stderr). The checklist call captured it.
      const zaiChoice = script.calls.checkbox[0].choices.find((c) => c.value === "zai");
      assert.match(zaiChoice.description, /free/i);
    });
  });
});

// ---------------------------------------------------------------------------
// Atomic write: cancel mid-flow writes nothing
// ---------------------------------------------------------------------------

describe("init atomic write: cancel mid-flow writes nothing", () => {
  it("Ctrl+C on the provider checklist writes no config", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckboxCancel();

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 1);
      // No file ever created.
      await assert.rejects(fs.readFile(filePath, "utf8"));
      assert.strictEqual(zai.invokes.length, 0);
    });
  });

  it("Ctrl+C on the password prompt writes no config", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePasswordCancel();

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 1);
      await assert.rejects(fs.readFile(filePath, "utf8"));
    });
  });

  it("Ctrl+C on the fallback preference writes no config", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("zai-key");
      script.queueConfirmCancel(); // fallback

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 1);
      await assert.rejects(fs.readFile(filePath, "utf8"));
    });
  });
});

// ---------------------------------------------------------------------------
// Zero-provider confirmation
// ---------------------------------------------------------------------------

describe("init zero-provider confirmation: default No returns to checklist", () => {
  it("Continue with none? default No → loops back to the checklist", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      // First checklist: empty selection.
      script.queueCheckbox([]);
      // Zero-provider confirm: No (default).
      script.queueConfirm(false);
      // Loops back to checklist: select zai and proceed.
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("zai-key");
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      // Two checklist prompts observed (loop-back witness).
      assert.strictEqual(script.calls.checkbox.length, 2);
      assert.match(stdoutChunks[0], /Z\.AI \(zai\): verified/);
    });
  });

  it("Continue with none? Yes → writes minimal config and pointer", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox([]);
      script.queueConfirm(true); // continue with none
      // After the zero-provider Yes the wizard still asks the fallback
      // preference so the user's preference is captured even with no
      // providers configured.
      script.queueConfirm(false);
      // Journal prompt (T7) — decline so the minimal write pins
      // journal:false (the confirm is honored, not ignored).
      script.queueConfirm(false);
      // Fusion prompt (T6) — decline so the minimal write pins
      // fusion:"occurrence" (the confirm is honored, not ignored).
      script.queueConfirm(false);

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written, {
        version: 1,
        fallbackEnabled: false,
        journal: false,
        fusion: "occurrence",
        providers: {},
      });
      assert.match(stdoutChunks[0], /no providers configured/i);
      assert.match(stdoutChunks[0], /Re-run `scoutline init`/i);
    });
  });
});

// ---------------------------------------------------------------------------
// Hyperlink + literal URL fallback
// ---------------------------------------------------------------------------

describe("init registration link: hyperlink + literal URL both rendered", () => {
  it("declining a key emits OSC 8 hyperlink AND the bare URL on separate lines", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const brave = makeFakeDescriptor({
        id: "brave",
        credentialEnvVars: ["BRAVE_SEARCH_API_KEY"],
        behaviour: "resolve",
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["brave"]);
      // Decline the key → registration link path.
      script.queueConfirm(false);
      // Fallback still asked.
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [brave.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const joined = stderrChunks.join("");
      // Hyperlink escape (OSC 8).
      assert.match(joined, /\x1B\]8;;/);
      // The literal URL appears on its own line for non-hyperlink terminals.
      assert.match(joined, /https:\/\/api\.search\.brave\.com\/app\/subscriptions/);
      // Brave not configured (skipped), so providers is empty.
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
    });
  });
});

// ---------------------------------------------------------------------------
// Env-key import offer
// ---------------------------------------------------------------------------

describe("init env-key import: candidate offered when ambient env has a key", () => {
  it("offers import for a provider whose canonical env var is set; verifies the imported key", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      // Env-import offer → Yes.
      script.queueConfirm(true);
      // Fallback.
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
        env: { Z_AI_API_KEY: "env-imported-key" },
      });

      // Snapshot and clear any ambient process.env key so the "wizard
      // never mutates process.env" assertion is not contaminated by the
      // test runner's own environment.
      const priorProcessKey = process.env.Z_AI_API_KEY;
      delete process.env.Z_AI_API_KEY;
      try {
        script.queueSelect(undefined); // Explicitly skip judge setup.
        const status = await handleInitWithHelp([], deps);
        assert.strictEqual(status, 0);
        // Imported key reached the file as the verified apiKey.
        const written = JSON.parse(await fs.readFile(filePath, "utf8"));
        assert.strictEqual(written.providers.zai.apiKey, "env-imported-key");
        assert.strictEqual(written.providers.zai.verification.status, "verified");
        // The wizard surfaced the env-var detection at the start of the flow.
        assert.match(stderrChunks.join(""), /Detected env key.*Z_AI_API_KEY/);
        // Probe was driven with the imported candidate in the ephemeral env.
        assert.strictEqual(zai.invokes[0].env.Z_AI_API_KEY, "env-imported-key");
        // process.env was not mutated by the wizard.
        assert.strictEqual(process.env.Z_AI_API_KEY, undefined);
      } finally {
        if (priorProcessKey !== undefined) process.env.Z_AI_API_KEY = priorProcessKey;
      }
    });
  });

  it("declining env-import falls through to ask-key-first (manual input)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      // Decline import.
      script.queueConfirm(false);
      // Then has-key Yes, manual password.
      script.queueConfirm(true);
      script.queuePassword("manual-key");
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
        env: { Z_AI_API_KEY: "env-imported-key" },
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.providers.zai.apiKey, "manual-key");
    });
  });
});

// ---------------------------------------------------------------------------
// Equal-weight checklist
// ---------------------------------------------------------------------------

describe("init provider checklist: registry-derived, equal weight", () => {
  it("choice list matches registry order and none is pre-checked", async () => {
    // Use the real BUILT_IN_PROVIDER_DESCRIPTORS so the assertion tracks
    // the registry exactly. We don't drive the prompts; we only inspect
    // the choice list handed to checkbox.
    const { BUILT_IN_PROVIDER_DESCRIPTORS } = await import("../dist/providers/registry.js");
    // Replace diagnostics with a no-op so create() doesn't construct a
    // real transport if the test ever accidentally advances.
    const descriptors = BUILT_IN_PROVIDER_DESCRIPTORS;
    const script = createScriptedPrompts();
    // Cancel immediately; we only need the choice list.
    script.queueCheckboxCancel();
    const store = createFakeConfigStore();
    const { deps } = createInitDeps({ descriptors, prompts: script.prompts, configStore: store });

    await handleInitWithHelp([], deps);

    const call = script.calls.checkbox[0];
    assert.ok(call, "checkbox was invoked");
    assert.deepStrictEqual(
      call.choices.map((c) => c.value),
      [...descriptors.map((d) => d.id)],
    );
    for (const choice of call.choices) {
      assert.strictEqual(choice.checked, false, `provider ${choice.value} must not be pre-checked`);
    }
  });

  it("spider choice renders Spider.cloud label with a free validation probe", async () => {
    // Same shape as the registry-order test above: cancel at the
    // checkbox and inspect only the spider choice. Building the
    // checklist calls providerMeta() for every registry provider, so a
    // missing PROVIDER_PROMPT_META row fails closed here.
    const { BUILT_IN_PROVIDER_DESCRIPTORS } = await import("../dist/providers/registry.js");
    const script = createScriptedPrompts();
    script.queueCheckboxCancel();
    const store = createFakeConfigStore();
    const { deps } = createInitDeps({ descriptors: BUILT_IN_PROVIDER_DESCRIPTORS, prompts: script.prompts, configStore: store });

    await handleInitWithHelp([], deps);

    const call = script.calls.checkbox[0];
    assert.ok(call, "checkbox was invoked");
    const spider = call.choices.find((c) => c.value === "spider");
    assert.ok(spider, "spider must be offered in the init checklist");
    assert.strictEqual(spider.name, "Spider.cloud");
    assert.match(spider.description, /validation probe is free/);
    assert.strictEqual(spider.checked, false);
  });
});

// ---------------------------------------------------------------------------
// Science providers in the init wizard (T2: PROVIDER_PROMPT_META rows +
// optional-field renderer guards + minimum keyless branch; AC-9 wording
// stays owner-flagged, keyed opt-in flow is T11)
// ---------------------------------------------------------------------------

describe("init checklist: science provider rows (T2 prompt-meta rows)", () => {
  it("five science providers appear in the checklist with labels and keyless notes", async () => {
    // GROUND: T2 — init.ts PROVIDER_PROMPT_META gains five rows (the
    // Record is total over ProviderId, so a missing row fails closed
    // in providerMeta). Building the checklist calls providerMeta for
    // every registry provider.
    const { BUILT_IN_PROVIDER_DESCRIPTORS } = await import("../dist/providers/registry.js");
    const script = createScriptedPrompts();
    script.queueCheckboxCancel();
    const store = createFakeConfigStore();
    const { deps } = createInitDeps({
      descriptors: BUILT_IN_PROVIDER_DESCRIPTORS,
      prompts: script.prompts,
      configStore: store,
    });

    await handleInitWithHelp([], deps);

    const call = script.calls.checkbox[0];
    assert.ok(call, "checkbox was invoked");
    const expectedLabels = {
      arxiv: "arXiv",
      openalex: "OpenAlex",
      crossref: "Crossref",
      pubmed: "PubMed",
      europepmc: "Europe PMC",
    };
    for (const [id, label] of Object.entries(expectedLabels)) {
      const choice = call.choices.find((c) => c.value === id);
      assert.ok(choice, `${id} must be offered in the init checklist`);
      assert.strictEqual(choice.name, label, `${id} label must be ${label}`);
      assert.strictEqual(choice.checked, false, `${id} must not be pre-checked`);
    }
  });

  it("keyless trio rows render the keyless note and free probe in the checklist description", async () => {
    // GROUND: T2 trio row shape — label, no envVar, no registrationUrl,
    // probeCostsCredit: false, keylessNote "no key required" (rendered
    // in the checklist description).
    const { BUILT_IN_PROVIDER_DESCRIPTORS } = await import("../dist/providers/registry.js");
    const script = createScriptedPrompts();
    script.queueCheckboxCancel();
    const store = createFakeConfigStore();
    const { deps } = createInitDeps({
      descriptors: BUILT_IN_PROVIDER_DESCRIPTORS,
      prompts: script.prompts,
      configStore: store,
    });

    await handleInitWithHelp([], deps);

    const call = script.calls.checkbox[0];
    for (const id of ["arxiv", "crossref", "europepmc"]) {
      const choice = call.choices.find((c) => c.value === id);
      assert.ok(choice, `${id} choice must exist`);
      assert.match(
        choice.description,
        /no key required/i,
        `${id} description must render the keyless note`,
      );
      assert.match(choice.description, /free/i, `${id} probe must be described as free`);
    }
  });

  it("openalex and pubmed rows describe keyless-with-upgrade economics", async () => {
    // GROUND: T2 row copy (REVISED 2026-09-10 economics — the prior
    // "100k/day, 10x" literal is stale): openalex keylessNote names the
    // metered keyless budget and recommends the free key; pubmed
    // keylessNote names the 3 r/s vs 10 r/s rates.
    const { BUILT_IN_PROVIDER_DESCRIPTORS } = await import("../dist/providers/registry.js");
    const script = createScriptedPrompts();
    script.queueCheckboxCancel();
    const store = createFakeConfigStore();
    const { deps } = createInitDeps({
      descriptors: BUILT_IN_PROVIDER_DESCRIPTORS,
      prompts: script.prompts,
      configStore: store,
    });

    await handleInitWithHelp([], deps);

    const call = script.calls.checkbox[0];
    const openalex = call.choices.find((c) => c.value === "openalex");
    assert.ok(openalex, "openalex choice must exist");
    assert.match(openalex.description, /1000 credits\/day/i, "openalex must state the keyless budget");
    assert.match(openalex.description, /free key recommended/i, "openalex must recommend the free key");
    const pubmed = call.choices.find((c) => c.value === "pubmed");
    assert.ok(pubmed, "pubmed choice must exist");
    assert.match(pubmed.description, /3 r\/s/i, "pubmed must state the keyless rate");
    assert.match(pubmed.description, /10 r\/s/i, "pubmed must state the keyed rate");
  });
});

describe("init wizard: minimum keyless branch for keyless science suppliers (T2)", () => {
  it("selecting arxiv skips key entry and verify-saves via the keyless probe (no password prompt, no registration link)", async (t) => {
    // GROUND: T2/T11 boundary ruling — the minimum keyless wizard
    // branch implied by the trio rows (skip key entry, keyless
    // diagnostics probe as verify-then-save validation) is T2 scope.
    // A keyless provider selected in the checklist must NOT receive
    // ask-key / password prompts; the keyless diagnostics probe is the
    // verify step.
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const arxiv = makeFakeDescriptor({
        id: "arxiv",
        credentialEnvVars: [],
        canonicalEnvVar: "__ARXIV_NONE__",
        behaviour: "resolve",
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["arxiv"]);
      // Fallback + journal + fusion confirms still apply after onboarding.
      script.queueConfirm(true);
      script.queueConfirm(true);
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };
      const { deps, stderrChunks } = createInitDeps({
        descriptors: [arxiv.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      // No key prompt: the confirm queue only saw fallback+journal.
      assert.equal(
        script.calls.confirm.filter((c) => /API key/i.test(c.message)).length,
        0,
        "keyless provider must not be asked for a key",
      );
      assert.equal(script.calls.password.length, 0, "keyless provider must not prompt for a password");
      assert.ok(!/Get an API key/i.test(stderrChunks.join("")), "no registration link for a keyless provider");
      // The keyless probe ran exactly once (verify-then-save).
      assert.equal(arxiv.invokes.length, 1, "keyless provider runs one diagnostics probe");
      // Written config carries the keyless onboarding without a key.
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.ok(written.providers.arxiv, "arxiv provider record must be written");
      assert.equal(written.providers.arxiv.apiKey, undefined, "no apiKey for keyless onboarding");
    });
  });

  it("keyless probe failure skips the supplier: one probe, skip notice on stderr, nothing saved", async (t) => {
    // Missing-pin fix: the failure path (probe fails -> writeStderr
    // "keyless probe failed (...); skipping." -> return "skip", nothing
    // saved) was implemented but unpinned; a mutation saving unverified
    // or falling through to the key prompt shipped green.
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const arxiv = makeFakeDescriptor({
        id: "arxiv",
        credentialEnvVars: [],
        canonicalEnvVar: "__ARXIV_NONE__",
        behaviour: "network",
      });

      const script = createScriptedPrompts();
      script.queueCheckbox(["arxiv"]);
      // Fallback + journal confirms still run after the skipped onboarding.
      script.queueConfirm(true);
      script.queueConfirm(true); // fusion (T6)
      script.queueConfirm(true);

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };
      const { deps, stderrChunks } = createInitDeps({
        descriptors: [arxiv.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      assert.equal(arxiv.invokes.length, 1, "one keyless probe attempt, then skip");
      assert.match(stderrChunks.join(""), /keyless probe failed/);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.equal(
        written.providers?.arxiv,
        undefined,
        "failed keyless probe must not write a provider record",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Dispatcher integration: main(["init", "--help"]) in-process
// ---------------------------------------------------------------------------

describe("init dispatch through main(): init --help returns 0, no config touch", () => {
  it("main(['init', '--help']) short-circuits before config load", async () => {
    const stdout = [];
    const stderr = [];
    const adapter = {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    };
    let storeCalls = 0;
    const fakeStore = {
      async inspect() {
        storeCalls += 1;
        return { status: "absent", filePath: "/tmp/none.json" };
      },
      async write() {
        storeCalls += 1;
      },
    };

    const status = await main(["init", "--help"], {
      invocation: adapter,
      env: {},
      initConfigStore: fakeStore,
    });

    assert.strictEqual(status, 0);
    assert.strictEqual(stderr.length, 0);
    // T3b: PREVIEW caveat is dropped.
    assert.ok(!/PREVIEW/.test(stdout[0]), "main dispatch must not carry PREVIEW caveat");
    assert.match(stdout[0], /Interactive onboarding wizard/i);
    // --help must not even inspect the store.
    assert.strictEqual(storeCalls, 0);
  });

  it("main(['init']) in non-TTY returns 1 with the graceful guard", async () => {
    const stdout = [];
    const stderr = [];
    const adapter = {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    };
    let storeWrites = 0;
    const fakeStore = {
      async inspect() {
        return { status: "absent", filePath: "/tmp/none.json" };
      },
      async write() {
        storeWrites += 1;
      },
    };

    const status = await main(["init"], {
      invocation: adapter,
      env: {},
      initConfigStore: fakeStore,
    });

    assert.strictEqual(status, 1);
    assert.match(stderr[stderr.length - 1], /interactive terminal/i);
    assert.strictEqual(storeWrites, 0);
  });

  it("main(['init']) survives a corrupt config without blocking (short-circuit before load)", async () => {
    // The wizard must NOT trigger the credentialed config-load path.
    // Drive main with an initConfigStore that returns "corrupt" via
    // inspect and prove the wizard still runs (non-TTY guard fires
    // before any inspect call would have mattered).
    const stdout = [];
    const stderr = [];
    const adapter = {
      stdoutIsTTY: false,
      stdinIsTTY: false,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    };
    const fakeStore = {
      async inspect() {
        return {
          status: "corrupt",
          filePath: "/tmp/corrupt.json",
          error: new Error("corrupt"),
        };
      },
      async write() {},
    };
    const status = await main(["init"], {
      invocation: adapter,
      env: {},
      initConfigStore: fakeStore,
    });
    // Non-TTY guard fires regardless of corrupt state.
    assert.strictEqual(status, 1);
    assert.match(stderr[stderr.length - 1], /interactive terminal/i);
  });
});

// ---------------------------------------------------------------------------
// T3b — Re-config menu: edit-key resets verification to unverified
// ---------------------------------------------------------------------------

describe("init re-config: edit-key invalidates prior verification (T3b)", () => {
  it("editing a provider key writes the new key; a successful re-probe yields verified", async () => {
    const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
    const initial = {
      version: 1,
      fallbackEnabled: true,
      providers: {
        zai: {
          apiKey: "old-key",
          onboarded: true,
          // Prior verification from an earlier Doctor probe.
          verification: { status: "verified", checkedAt: 1_000 },
        },
      },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-key");
    script.queueSelect("zai");
    script.queuePassword("new-key");
    // After the successful edit, the menu loops back → cancel.
    script.queueSelect("cancel");

    const { deps, stdoutChunks } = createInitDeps({
      descriptors: [zai.descriptor],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    const written = writes[0].config;
    assert.strictEqual(written.providers.zai.apiKey, "new-key");
    // The wizard's inline re-probe succeeded → verified. The OLD
    // verification record (checkedAt: 1_000) is REPLACED by the new
    // one (checkedAt from the injected clock). The "reset" contract
    // means the prior verified state is never carried over blindly —
    // a fresh probe is required to re-establish it.
    assert.strictEqual(written.providers.zai.verification.status, "verified");
    assert.strictEqual(written.providers.zai.verification.checkedAt, 1_700_000_000_000);
    assert.notStrictEqual(written.providers.zai.verification.checkedAt, 1_000);
    // Summary mentions the update + points at doctor.
    assert.match(stdoutChunks.join(""), /key updated/i);
    // Old key never leaked.
    const allOutput = stdoutChunks.join("");
    assert.ok(!allOutput.includes("old-key"), "old key must not leak");
  });

  it("editing a provider key with a network failure resets verification to unverified", async () => {
    const zai = makeFakeDescriptor({
      id: "zai",
      behaviour: () => {
        throw new NetworkError("offline");
      },
    });
    const initial = {
      version: 1,
      providers: {
        zai: {
          apiKey: "old-key",
          onboarded: true,
          verification: { status: "verified", checkedAt: 1_000 },
        },
      },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-key");
    script.queueSelect("zai");
    script.queuePassword("new-key");
    // Network-error → offer save-unverified Yes.
    script.queueConfirm(true);
    // Menu loops back → cancel.
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [zai.descriptor],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    const written = writes[0].config;
    assert.strictEqual(written.providers.zai.apiKey, "new-key");
    // The key was edited AND the re-probe failed → verification
    // resets to unverified (the prior "verified" is invalidated;
    // Doctor can re-promote after a later successful probe).
    assert.strictEqual(written.providers.zai.verification.status, "unverified");
    assert.strictEqual(written.providers.zai.verification.reason, "network-deferred");
  });
});

// ---------------------------------------------------------------------------
// T3b — Re-config menu: change-fallback
// ---------------------------------------------------------------------------

describe("init re-config: change-fallback persists the new preference", () => {
  it("toggling fallbackEnabled writes the updated config", async () => {
    const initial = {
      version: 1,
      fallbackEnabled: true,
      providers: { zai: { apiKey: "key" } },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("change-fallback");
    // New preference: No (disable fallback).
    script.queueConfirm(false);
    // Menu loops back → cancel.
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].config.fallbackEnabled, false);
  });
});

describe("init judge setup: fresh flow, re-config and cancel", () => {

  it("judge setup lists scoped SystemOne profiles and preserves inactive TypeSafe settings", async () => {
    const models = ["liquid/d1-ultra","liquid/d1.2","baseten/elephant-1","nace-ai/drex-max","perplexity/pplx-decider-v1.2"];
    for (const model of models) {
      const inactive = { model: "jev-1.13.0", apiKey: "inactive-synthetic-key", transmitConsent: false };
      const store = createFakeConfigStore({ initial: {
        version: 1, providers: { zai: { apiKey: "provider" } },
        judge: { route: "typesafe", typesafe: inactive },
      } });
      const script = createScriptedPrompts();
      script.queueSelect("setup-judge"); script.queueSelect("openrouter"); script.queueSelect(model);
      script.queuePassword("selected-synthetic-key"); script.queueConfirm(false); script.queueSelect("cancel");
      let choices;
      let labels;
      const select = script.prompts.select;
      script.prompts.select = async (message, items) => {
        if (message.includes("judge profile should investigations use")) {
          choices = items.map(item => item.value);
          labels = items.map(item => item.name);
        }
        return select(message, items);
      };
      const { deps, stdoutChunks, stderrChunks } = createInitDeps({
        descriptors: [], prompts: script.prompts, configStore: store,
      });
      assert.equal(await handleInitWithHelp([], deps), 0);
      assert.equal(choices.length, 13);
      for (const expected of models) assert.ok(choices.includes(expected));
      assert.equal(choices[0], "typesafe/jev-1.14", "shipped default stays first");
      assert.match(labels[0], /\(default\)/, "route default is labeled");
      for (const label of labels.slice(1)) {
        assert.match(label, /\(experimental\)/, "non-default profiles are labeled experimental");
      }
      const saved = store.getConfig().judge;
      assert.equal(saved.openrouter.model, model);
      assert.equal(saved.openrouter.transmitConsent, false);
      assert.deepEqual(saved.typesafe, inactive);
      assert.match(stdoutChunks.join(""), /saved, not live-verified/);
      assert.doesNotMatch(stdoutChunks.join("") + stderrChunks.join(""), /selected-synthetic-key|inactive-synthetic-key/);
    }
  });
  it("full reset discards both prior judge profiles before new setup", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "provider" } }, judge: { route: "typesafe", openrouter: { apiKey: "old-or", transmitConsent: true }, typesafe: { apiKey: "old-direct", model: "jev-1.14.0", transmitConsent: true } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("rerun-full");
    script.queueCheckbox([]);
    script.queueConfirm(true);
    script.queueConfirm(true);
    script.queueConfirm(true);
    script.queueConfirm(true);
    script.queueSelect("openrouter");
    script.queueSelect("typesafe/jev-1.14");
    script.queuePassword("");
    script.queueConfirm(false);
    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    assert.equal(await handleInitWithHelp([], deps), 0);
    const saved = store.getConfig();
    assert.deepEqual(saved.judge, { route: "openrouter", openrouter: { model: "typesafe/jev-1.14", transmitConsent: false } });
  });

  it("blank judge key removes the selected stored credential only", async () => {
    const inactive = { apiKey: "other-key", model: "jev-1.14.0", transmitConsent: true };
    const initial = { version: 1, providers: { zai: { apiKey: "provider" } }, judge: { route: "openrouter", openrouter: { apiKey: "wrong-key", model: "typesafe/jev-1.13", transmitConsent: true }, typesafe: inactive } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("setup-judge");
    script.queueSelect("openrouter");
    script.queueSelect("typesafe/jev-1.14");
    script.queuePassword("");
    script.queueConfirm(true);
    script.queueSelect("cancel");
    const { deps, stdoutChunks, stderrChunks } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    assert.equal(await handleInitWithHelp([], deps), 0);
    const judge = store.getConfig().judge;
    assert.equal(Object.hasOwn(judge.openrouter, "apiKey"), false);
    assert.deepEqual(judge.typesafe, inactive);
    const { resolveJudgeSettings } = await import("../dist/lib/judge-config.js");
    assert.throws(() => resolveJudgeSettings({}, judge));
    assert.equal(resolveJudgeSettings({ OPENROUTER_API_KEY: "environment" }, judge).apiKey, "environment");
    assert.match(script.calls.password[0].message, /remov/i);
    assert.doesNotMatch(stdoutChunks.join("") + stderrChunks.join(""), /wrong-key|other-key/);
  });

  it("reconfiguration offers saved route and model first and replaces the selected key", async () => {
    const inactive = { model: "typesafe/jev-1.13", apiKey: "other-key", transmitConsent: true };
    const initial = { version: 1, providers: { zai: { apiKey: "provider" } }, judge: { route: "typesafe", openrouter: inactive, typesafe: { model: "jev-1.14.0", apiKey: "old-key", transmitConsent: true } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("setup-judge");
    const select = script.prompts.select;
    script.prompts.select = async (message, choices) => {
      if (message.startsWith("Which judge access route") || message.includes("judge profile should investigations use")) {
        script.queueSelect(choices[0].value);
      }
      return select(message, choices);
    };
    script.queuePassword("new-key");
    script.queueConfirm(true);
    const confirm = script.prompts.confirm;
    script.prompts.confirm = async (...args) => {
      const answer = await confirm(...args);
      script.queueSelect("cancel");
      return answer;
    };
    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    assert.equal(await handleInitWithHelp([], deps), 0);
    const saved = store.getConfig().judge;
    assert.equal(saved.route, "typesafe");
    assert.deepEqual(saved.typesafe, { model: "jev-1.14.0", apiKey: "new-key", transmitConsent: true });
    assert.deepEqual(saved.openrouter, inactive);
  });

  it("fresh flow stores route, model, key and per-route consent", async () => {
    const store = createFakeConfigStore();
    const script = createScriptedPrompts();
    script.queueCheckbox([]);
    script.queueConfirm(true); // continue with no providers
    script.queueConfirm(true); // fallback
    script.queueConfirm(true); // journal
    script.queueConfirm(true); // fusion
    script.queueSelect("openrouter"); // judge route
    script.queueSelect("typesafe/jev-1.14"); // judge model
    script.queuePassword("or-secret"); // judge key
    script.queueConfirm(true); // transmission consent

    const { deps, stdoutChunks, stderrChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0].config.judge, {
      route: "openrouter",
      openrouter: { model: "typesafe/jev-1.14", transmitConsent: true, apiKey: "or-secret" },
    });
    const output = stdoutChunks.join("") + stderrChunks.join("");
    assert.ok(output.includes("not live-verified"));
    assert.ok(!output.includes("or-secret"));
  });

  it("cancelling the judge step writes no judge section", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "zai-secret" } }, judge: { route: "typesafe" } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("setup-judge");
    script.queueSelectCancel(); // cancel at the route choice
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    assert.strictEqual(store.getWrites().length, 0);
    assert.equal(script.calls.select.length, 3);
    assert.equal(script.calls.select[2].message, "What would you like to do?");
    assert.deepEqual(store.getConfig(), initial);
  });

  it("a fresh run that skips judge setup keeps a saved judge section", async () => {
    const store = createFakeConfigStore({ initial: { version: 1, providers: {}, judge: { route: "typesafe" } } });
    const script = createScriptedPrompts();
    script.queueCheckbox([]);
    script.queueConfirm(true); // continue with no providers
    script.queueConfirm(true); // fallback
    script.queueConfirm(true); // journal
    script.queueConfirm(true); // fusion
    script.queueSelectCancel(); // cancel the judge step

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0].config.judge, { route: "typesafe" });
  });

  it("init re-config: judge setup preserves unrelated settings", async () => {
    const initial = {
      version: 1,
      providers: { zai: { apiKey: "zai-secret" } },
      routing: { search: ["tavily"] },
      fallbackEnabled: false,
      journal: false,
      fusion: "occurrence",
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("setup-judge");
    script.queueSelect("typesafe");
    script.queueSelect("jev-1.14.0");
    script.queuePassword("");
    script.queueConfirm(false);
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0].config.judge, {
      route: "typesafe",
      typesafe: { model: "jev-1.14.0", transmitConsent: false },
    });
    assert.deepStrictEqual(writes[0].config.providers, initial.providers);
    assert.deepStrictEqual(writes[0].config.routing, initial.routing);
    assert.strictEqual(writes[0].config.fallbackEnabled, false);
    assert.strictEqual(writes[0].config.journal, false);
    assert.strictEqual(writes[0].config.fusion, "occurrence");
  });

});

// ---------------------------------------------------------------------------
// T7 — Journal disclosure prompt (PRD AC9 / ADR-0008)
// ---------------------------------------------------------------------------

describe("init journal prompt (T7): one-time disclosure, default enabled", () => {
  function minimalFreshScript(script) {
    script.queueCheckbox(["zai"]);
    script.queueConfirm(true); // has key
    script.queuePassword("zai-key");
    script.queueConfirm(true); // fallback
    return script;
  }

  function realStoreAdapter(filePath) {
    const realStorePromise = import("../dist/lib/config-store.js");
    return {
      async inspect() {
        const realStore = await realStorePromise;
        return realStore.inspectConfig({ filePath });
      },
      async write(config, options) {
        const realStore = await realStorePromise;
        await realStore.writeConfig(config, { filePath, ...options });
      },
    };
  }

  it("default Yes writes top-level journal:true; summary line surfaces it", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = minimalFreshScript(createScriptedPrompts());
      script.queueConfirm(true); // journal: keep (default Yes)
      script.queueConfirm(true); // fusion: keep (default rrf)

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.journal, true);
      // The disclosure was a journal confirm (wizard-visible contract).
      const confirmMessages = script.calls.confirm.map((c) => c.message).join("\n");
      assert.match(confirmMessages, /journal/i);
      assert.match(stdoutChunks[0], /journal=true/);
    });
  });

  it("declining writes journal:false (the privacy off-switch honored at disclosure time)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = minimalFreshScript(createScriptedPrompts());
      script.queueConfirm(false); // journal: no
      script.queueConfirm(false); // fusion: no (occurrence)

      const { deps } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.journal, false);
    });
  });

  it("cancel on the journal prompt writes nothing (exit 1)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = minimalFreshScript(createScriptedPrompts());
      script.queueConfirmCancel(); // journal prompt: Ctrl+C

      const { deps } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 1);
      await assert.rejects(fs.readFile(filePath, "utf8"));
    });
  });

  it("re-config 'Change journaling' toggles an existing config (absent = default Yes)", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("change-journal");
    script.queueConfirm(false); // journal: no
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });
    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].config.journal, false);
  });
});

// ---------------------------------------------------------------------------
// Fusion-lane T6 — init fusion disclosure prompt (DESIGN D6)
// ---------------------------------------------------------------------------

describe("init fusion prompt (T6): one-time disclosure, default rrf", () => {
  function realStoreAdapter(filePath) {
    const realStorePromise = import("../dist/lib/config-store.js");
    return {
      async inspect() {
        const realStore = await realStorePromise;
        return realStore.inspectConfig({ filePath });
      },
      async write(config, options) {
        const realStore = await realStorePromise;
        await realStore.writeConfig(config, { filePath, ...options });
      },
    };
  }

  it("default Yes writes top-level fusion:'rrf'; the disclosure was a fusion confirm", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true); // has key
      script.queuePassword("zai-key");
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal
      script.queueConfirm(true); // fusion: keep default (rrf)

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.fusion, "rrf");
      // The disclosure was a fusion confirm (wizard-visible contract).
      const confirmMessages = script.calls.confirm.map((c) => c.message).join("\n");
      assert.match(confirmMessages, /fusion|rank merged/i);
    });
  });

  it("declining writes fusion:'occurrence' (the legacy byte-identical escape hatch)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true); // has key
      script.queuePassword("zai-key");
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal
      script.queueConfirm(false); // fusion: no (occurrence)

      const { deps } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.fusion, "occurrence");
    });
  });

  it("cancel on the fusion prompt writes nothing (exit 1)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true); // has key
      script.queuePassword("zai-key");
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal
      script.queueConfirmCancel(); // fusion prompt: Ctrl+C

      const { deps } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: realStoreAdapter(filePath),
      });
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 1);
      await assert.rejects(fs.readFile(filePath, "utf8"));
    });
  });

  it("non-TTY: the refuse fires before any prompt — zero fusion prompts, no fusion key written", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore();
    const zai = makeFakeDescriptor({ id: "zai" });
    const { deps } = createInitDeps({
      descriptors: [zai.descriptor],
      prompts: script.prompts,
      configStore: store,
      stdinIsTTY: false,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 1);
    assert.strictEqual(script.calls.confirm.length, 0, "no confirm of any kind under non-TTY");
    assert.strictEqual(store.getWrites().length, 0);
    const written = store.getConfig();
    assert.ok(written === null || written.fusion === undefined, "no fusion key written");
  });
});

// ---------------------------------------------------------------------------
// T3b — Re-config menu: remove-provider
// ---------------------------------------------------------------------------

describe("init re-config: remove-provider drops the entry", () => {
  it("removing a provider deletes its entry and persists", async () => {
    const initial = {
      version: 1,
      providers: {
        zai: { apiKey: "zai-key" },
        minimax: { apiKey: "mmx-key" },
      },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("remove-provider");
    script.queueSelect("minimax");
    script.queueConfirm(true); // confirm removal
    // Menu loops back → cancel.
    script.queueSelect("cancel");

    const { deps, stdoutChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    const providers = writes[0].config.providers;
    assert.ok(!providers.minimax, "minimax must be removed");
    assert.ok(providers.zai, "zai must remain");
    assert.match(stdoutChunks.join(""), /MiniMax: removed/i);
  });

  it("removing the last provider persists empty config via allowEmpty: true against real store", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const initial = {
        version: 1,
        providers: {
          minimax: { apiKey: "mmx-key", onboarded: true },
        },
      };
      await fs.writeFile(filePath, JSON.stringify(initial, null, 2), "utf8");

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath });

      const script = createScriptedPrompts();
      script.queueSelect("remove-provider");
      script.queueSelect("minimax");
      script.queueConfirm(true);
      script.queueSelect("cancel");

      const { deps, stdoutChunks } = createInitDeps({
        descriptors: [],
        prompts: script.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      assert.match(stdoutChunks.join(""), /MiniMax: removed/i);

      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
    });
  });

  it("rerun-full selecting zero providers persists empty config via allowEmpty: true against real store", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const initial = {
        version: 1,
        providers: {
          zai: { apiKey: "zai-key", onboarded: true },
        },
      };
      await fs.writeFile(filePath, JSON.stringify(initial, null, 2), "utf8");

      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath });

      const script = createScriptedPrompts();
      script.queueSelect("rerun-full");
      script.queueCheckbox([]);
      script.queueConfirm(true); // continue with no providers confirmation
      script.queueConfirm(true); // fallback preference
      script.queueConfirm(true); // journal prompt
      script.queueConfirm(true); // fusion prompt (T6)

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);

      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
    });
  });

  it("fresh onboarding flow on torn-down config (empty file + populated .bak) exits 0 and writes config", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const empty = { version: 1, providers: {} };
      const populated = {
        version: 1,
        providers: {
          tavily: { apiKey: "tvly-test", onboarded: true },
        },
      };
      await fs.writeFile(filePath, JSON.stringify(empty, null, 2), "utf8");
      await fs.writeFile(bakPath, JSON.stringify(populated, null, 2), "utf8");

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath });

      const script = createScriptedPrompts();
      // Fresh flow reached on empty valid config: checklist with no selection
      script.queueCheckbox([]);
      script.queueConfirm(true); // continue with no providers
      script.queueConfirm(true); // fallback preference
      script.queueConfirm(true); // journal prompt
      script.queueConfirm(true); // fusion prompt (T6)

      const { deps } = createInitDeps({
        descriptors: [],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);

      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
    });
  });

  it("agent-step write succeeds on torn-down config (empty file + populated .bak)", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const bakPath = path.join(dir, "config.json.bak");
      const empty = { version: 1, providers: {} };
      const populated = {
        version: 1,
        providers: {
          tavily: { apiKey: "tvly-test", onboarded: true },
        },
      };
      await fs.writeFile(filePath, JSON.stringify(empty, null, 2), "utf8");
      await fs.writeFile(bakPath, JSON.stringify(populated, null, 2), "utf8");

      const home = path.join(dir, "home");
      const configRoot = path.join(home, ".config", "scoutline");
      await fs.mkdir(path.join(home, ".claude"), { recursive: true });

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath });

      const script = createScriptedPrompts();
      // Agent registration step prompt:
      script.queueConfirm(true); // register claude
      // Subsequent onboarding checklist:
      script.queueCheckbox([]);
      script.queueConfirm(true); // continue with none
      script.queueConfirm(true); // fallback preference
      script.queueConfirm(true); // journal prompt
      script.queueConfirm(true); // fusion prompt (T6)

      const { deps } = createInitDeps({
        descriptors: [],
        prompts: script.prompts,
        configStore: store,
        agentRegistrationRoots: { home, configRoot },
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);

      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepStrictEqual(written.providers, {});
      assert.strictEqual(written.agentRules?.claude, true);
    });
  });
});

// ---------------------------------------------------------------------------
// T3b — Corrupt-config repair
// ---------------------------------------------------------------------------

describe("init corrupt-config repair: backup + rewrite (T3b)", () => {
  it("declining repair exits 1 without modifying the file", async () => {
    const script = createScriptedPrompts();
    let backupCalled = false;
    const store = {
      async inspect() {
        return {
          status: "corrupt",
          filePath: "/tmp/corrupt.json",
          error: new Error("Unexpected token }"),
        };
      },
      async write() {
        throw new Error("write must not be called when repair is declined");
      },
      backupCorrupt: async () => {
        backupCalled = true;
        return true;
      },
    };
    const { deps, stderrChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });
    // Decline the repair.
    script.queueConfirm(false);

    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 1);
    assert.ok(!backupCalled, "backup must not run when repair is declined");
    const joined = stderrChunks.join("");
    assert.match(joined, /corrupt/i);
    assert.match(joined, /declined/i);
  });

  it("accepting repair with a successful backup runs the fresh flow", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      // Write a corrupt config to disk.
      await fs.writeFile(filePath, "{not-json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      // Accept repair.
      script.queueConfirm(true);
      // Fresh flow: select zai, has-key, password, fallback.
      script.queueCheckbox(["zai"]);
      script.queueConfirm(true);
      script.queuePassword("fresh-key");
      script.queueConfirm(true);
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
        async backupCorrupt(src, dst) {
          const fs2 = await import("node:fs/promises");
          await fs2.rename(src, dst);
          return true;
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
      });

      script.queueSelect(undefined); // Explicitly skip judge setup.
      const status = await handleInitWithHelp([], deps);
      assert.strictEqual(status, 0);
      const joined = stderrChunks.join("");
      assert.match(joined, /corrupt/i);
      assert.match(joined, /backed up corrupt config/i);
      // Fresh config landed on disk with the new key.
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.strictEqual(written.providers.zai.apiKey, "fresh-key");
      // The backup exists alongside.
      const fs2 = await import("node:fs/promises");
      const entries = await fs2.readdir(dir);
      const backup = entries.find((e) => e.endsWith(".bak"));
      assert.ok(backup, "a .bak backup file must exist");
      const backupContent = await fs2.readFile(path.join(dir, backup), "utf8");
      assert.strictEqual(backupContent, "{not-json", "backup preserves the corrupt bytes");
    });
  });
});

// ---------------------------------------------------------------------------
// #594 — corrupt-config repair with the PRODUCTION default store
// ---------------------------------------------------------------------------

describe("init corrupt-config repair: default store backup (#594)", () => {
  const FIXED_NOW = 1_700_000_000_000;

  /**
   * Message-driven prompt double: answers every confirm with `onConfirm`
   * (default true) so the same script terminates cleanly on both base
   * (which asks the extra "WITHOUT a backup?" question) and head.
   */
  function createRepairPrompts({ onConfirm } = {}) {
    const confirms = [];
    return {
      confirms,
      prompts: {
        async checkbox() {
          return [];
        },
        async select() {
          return undefined;
        },
        async confirm(message, defaultYes) {
          confirms.push({ message, defaultYes });
          return onConfirm ? onConfirm(message, defaultYes) : true;
        },
        async password(message) {
          throw new Error("unexpected password prompt: " + message);
        },
        async input(message) {
          throw new Error("unexpected input prompt: " + message);
        },
      },
    };
  }

  async function runInitMain({
    filePath,
    home,
    configRoot,
    prompts,
    configStore,
    now = () => FIXED_NOW,
  }) {
    const stdout = [];
    const stderr = [];
    const invocation = {
      stdoutIsTTY: true,
      stdinIsTTY: true,
      environmentOutputMode: "data",
      readStdin: async () => "",
      writeStdout: (v) => stdout.push(v),
      writeStderr: (v) => stderr.push(v),
      runQuietly: async (op) => op(),
      setExitCode: () => {},
    };
    const { createDefaultConfigStore } = await import("../dist/commands/init.js");
    const status = await main(["init"], {
      invocation,
      env: {},
      now,
      providerDescriptors: [],
      initPrompts: prompts,
      initConfigStore: configStore ?? createDefaultConfigStore({ filePath }),
      loadScoutlineConfig: async () => ({ version: 1, providers: {} }),
      agentRegistrationRoots: { home, configRoot },
    });
    return { status, stdout: stdout.join(""), stderr: stderr.join("") };
  }

  it("default store accepting repair renames corrupt bytes to .corrupt-<ts>.bak and asks no second question", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{not-json\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts();
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 0);
      assert.equal(
        recorded.confirms.filter((c) => /Back up the corrupt config/.test(c.message)).length,
        1,
        "the backup consent prompt is asked exactly once",
      );
      assert.deepEqual(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)),
        [],
        "no second no-backup question when the default store backs up the file",
      );
      assert.ok(
        !/WITHOUT a backup/.test(result.stderr),
        "the explicit no-backup prompt must not be printed",
      );
      assert.ok(
        !/Could not create a backup/.test(result.stderr),
        "the default store must not report a failed backup",
      );
      assert.match(result.stderr, /Backed up corrupt config to /);
      assert.match(result.stderr, /The corrupt file has been set aside/);

      assert.equal(
        await fs.readFile(backupPath, "utf8"),
        corruptBytes,
        "the .corrupt-<timestamp>.bak holds the exact original corrupt bytes",
      );
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(written.providers, {}, "the fresh flow rewrites a valid live config");
    });
  });

  it("default store keeps a pre-existing .bak distinct and corrupt bytes survive a later write", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{broken-config";
      const priorBak = `${JSON.stringify({ version: 1, providers: { zai: { apiKey: "old-key" } } }, null, 2)}\n`;
      await fs.writeFile(filePath, corruptBytes, "utf8");
      await fs.writeFile(`${filePath}.bak`, priorBak, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts();
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });
      assert.equal(result.status, 0);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        0,
      );
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      assert.equal(
        await fs.readFile(`${filePath}.bak`, "utf8"),
        priorBak,
        "pre-existing rotating .bak is not conflated with the corrupt backup",
      );

      // A later write rotates .bak again; corrupt bytes stay safe in .corrupt-<ts>.bak.
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      await createDefaultConfigStore({ filePath }).write(
        { version: 1, providers: {} },
        { allowEmpty: true },
      );
      assert.equal(
        await fs.readFile(backupPath, "utf8"),
        corruptBytes,
        "corrupt bytes survive a subsequent writeConfig rotation of .bak",
      );
      assert.notEqual(
        await fs.readFile(`${filePath}.bak`, "utf8"),
        corruptBytes,
        "the single-generation .bak rotates away while the corrupt backup remains",
      );
    });
  });

  it("default store declining repair exits 1 and leaves the corrupt file untouched", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{decline-me";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return false;
          throw new Error("unexpected confirm after declining repair: " + message);
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /corrupt/i);
      assert.match(result.stderr, /Declined repair/);
      assert.equal(recorded.confirms.length, 1);
      assert.equal(await fs.readFile(filePath, "utf8"), corruptBytes);
      const corruptBackups = (await fs.readdir(dir)).filter((e) =>
        e.startsWith("config.json.corrupt-"),
      );
      assert.deepEqual(corruptBackups, [], "declining must not create a backup file");
    });
  });

  it("a failed rename keeps the explicit no-backup question and declining leaves the file untouched", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{rename-fails";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const failingStore = {
        ...createDefaultConfigStore({ filePath }),
        async backupCorrupt() {
          return false;
        },
      };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          if (/WITHOUT a backup/.test(message)) return false;
          throw new Error("unexpected confirm: " + message);
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
        configStore: failingStore,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Could not create a backup/);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        1,
        "a failed rename must still ask before rewriting without a backup",
      );
      assert.match(result.stderr, /Declined\. Repair aborted/);
      assert.equal(await fs.readFile(filePath, "utf8"), corruptBytes);
    });
  });

  it("a failed rename accepting the explicit no-backup rewrite runs the fresh flow", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{rename-fails-accept";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const failingStore = {
        ...createDefaultConfigStore({ filePath }),
        async backupCorrupt() {
          return false;
        },
      };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          if (/WITHOUT a backup/.test(message)) return true;
          return true;
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
        configStore: failingStore,
      });

      assert.equal(result.status, 0);
      assert.match(result.stderr, /Could not create a backup/);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        1,
      );
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(written.providers, {});
      const corruptBackups = (await fs.readdir(dir)).filter((e) =>
        e.startsWith("config.json.corrupt-"),
      );
      assert.deepEqual(corruptBackups, [], "failed rename creates no backup file");
    });
  });

  it("default store never overwrites an existing .corrupt-<ts>.bak target", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{new-corrupt";
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;
      const existingBackup = "{earlier-backup";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      await fs.writeFile(backupPath, existingBackup, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          if (/WITHOUT a backup/.test(message)) return false;
          throw new Error("unexpected confirm: " + message);
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Could not create a backup/);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        1,
        "an existing backup target makes the backup fail and asks before clobbering",
      );
      assert.equal(
        await fs.readFile(backupPath, "utf8"),
        existingBackup,
        "the existing backup target must be left untouched",
      );
      assert.equal(await fs.readFile(filePath, "utf8"), corruptBytes);
    });
  });

  it("default store backupCorrupt guards the source path against test-isolation violations", async (t) => {
    if (process.platform === "win32") {
      t.skip("requires symlink permissions to escape isolation roots");
      return;
    }
    await withTempDir(t, async (dir) => {
      const allowedTmp = path.join(dir, "allowed-tmp");
      const outsideDir = path.join(dir, "outside-source");
      await fs.mkdir(allowedTmp, { recursive: true });
      await fs.mkdir(outsideDir, { recursive: true });
      const outsideTarget = path.join(outsideDir, "config.json");
      const corruptBytes = "{outside-source\n";
      await fs.writeFile(outsideTarget, corruptBytes, "utf8");
      // The source path's directory is inside the allowed root, but the
      // symlink resolves outside every isolation root: only the source
      // guard rejects it (the lock's stateDir check would pass).
      const escapeSource = path.join(allowedTmp, "escape-config.json");
      await fs.symlink(outsideTarget, escapeSource);
      const backupPath = path.join(allowedTmp, "config.json.corrupt-1700000000000.bak");

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath: escapeSource });
      assert.equal(
        typeof store.backupCorrupt,
        "function",
        "default store implements backupCorrupt",
      );

      const savedTmp = {
        TMPDIR: process.env.TMPDIR,
        TMP: process.env.TMP,
        TEMP: process.env.TEMP,
      };
      process.env.TMPDIR = allowedTmp;
      process.env.TMP = allowedTmp;
      process.env.TEMP = allowedTmp;
      try {
        await assert.rejects(
          () => store.backupCorrupt(escapeSource, backupPath),
          (error) =>
            (error?.code === "TEST_ISOLATION_VIOLATION" ||
              /Refusing test write/.test(String(error?.message))) &&
            /init:backupCorrupt/.test(String(error?.message ?? "")),
          "source path outside isolation roots must be rejected by the backupCorrupt guard",
        );
        assert.equal(
          await fs.readFile(outsideTarget, "utf8"),
          corruptBytes,
          "symlink target must remain untouched",
        );
        assert.equal(
          (await fs.lstat(escapeSource)).isSymbolicLink(),
          true,
          "source symlink must remain in place",
        );
        await assert.rejects(() => fs.stat(backupPath), { code: "ENOENT" });
      } finally {
        for (const key of ["TMPDIR", "TMP", "TEMP"]) {
          if (savedTmp[key] === undefined) delete process.env[key];
          else process.env[key] = savedTmp[key];
        }
      }

      // Positive control: both paths inside an allowed temp root still rename.
      const controlSource = path.join(allowedTmp, "control-config.json");
      await fs.writeFile(controlSource, corruptBytes, "utf8");
      const controlBackup = path.join(allowedTmp, "control.corrupt-1700000000000.bak");
      assert.equal(await store.backupCorrupt(controlSource, controlBackup), true);
      assert.equal(await fs.readFile(controlBackup, "utf8"), corruptBytes);
      await assert.rejects(() => fs.stat(controlSource), { code: "ENOENT" });
    });
  });

  it("default store rejects a symlink source instead of reporting an unstable backup", async (t) => {
    if (process.platform === "win32") {
      t.skip("requires symlink permissions");
      return;
    }
    await withTempDir(t, async (dir) => {
      const target = path.join(dir, "real-corrupt.json");
      const link = path.join(dir, "config.json");
      const corruptBytes = "{corrupt-target\n";
      await fs.writeFile(target, corruptBytes, "utf8");
      try {
        await fs.symlink(target, link);
      } catch (error) {
        if (
          error?.code === "EPERM" ||
          error?.code === "EACCES" ||
          error?.code === "ENOSYS"
        ) {
          t.skip("symlinks are unavailable in this environment");
          return;
        }
        throw error;
      }
      const backupPath = `${link}.corrupt-${FIXED_NOW}.bak`;
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath: link });

      assert.equal(
        await store.backupCorrupt(link, backupPath),
        false,
        "a symlink source must not be reported as a successful byte-preserving backup",
      );
      assert.equal((await fs.lstat(link)).isSymbolicLink(), true);
      assert.equal(await fs.readFile(target, "utf8"), corruptBytes);
      await assert.rejects(() => fs.stat(backupPath), { code: "ENOENT" });
    });
  });

  it("default store returns false when the source is missing during backup", async (t) => {
    await withTempDir(t, async (dir) => {
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const store = createDefaultConfigStore({ filePath: path.join(dir, "config.json") });
      const missingSource = path.join(dir, "missing.json");
      const missingBackup = path.join(dir, "missing.json.corrupt-1.bak");
      assert.equal(await store.backupCorrupt(missingSource, missingBackup), false);
      await assert.rejects(() => fs.stat(missingBackup), { code: "ENOENT" });
    });
  });

  it("default store stops repair when another process already repaired the config", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "{not-json\n", "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const otherTerminalValue = ["other", "terminal", "fixture"].join("-");
      const repaired = {
        version: 1,
        providers: { zai: { apiKey: otherTerminalValue, onboarded: true } },
      };

      const recorded = createRepairPrompts({
        onConfirm: async (message) => {
          if (/Back up the corrupt config/.test(message)) {
            // Another terminal finishes its repair while this one waits.
            await fs.writeFile(filePath, JSON.stringify(repaired, null, 2), "utf8");
            return true;
          }
          return true;
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /no longer corrupt/i);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        0,
        "aborting on a concurrent repair must not offer a no-backup rewrite",
      );
      const live = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.equal(
        live.providers.zai.apiKey,
        otherTerminalValue,
        "the repaired config must stay live",
      );
      const corruptBackups = (await fs.readdir(dir)).filter((e) =>
        e.startsWith("config.json.corrupt-"),
      );
      assert.deepEqual(
        corruptBackups,
        [],
        "a now-valid config must not be moved to a corrupt backup",
      );
    });
  });

  it("default store rename failure when the source disappears keeps the explicit no-backup prompt", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      await fs.writeFile(filePath, "{disappear", "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");

      const recorded = createRepairPrompts({
        onConfirm: async (message) => {
          if (/Back up the corrupt config/.test(message)) {
            // Source vanishes before the default store's rename attempt, so
            // fs.rename throws ENOENT on the real rename branch.
            await fs.rm(filePath);
            return true;
          }
          if (/WITHOUT a backup/.test(message)) return false;
          throw new Error("unexpected confirm: " + message);
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.match(result.stderr, /Could not create a backup/);
      assert.equal(
        recorded.confirms.filter((c) => /WITHOUT a backup/.test(c.message)).length,
        1,
        "the default-store rename failure must still ask before rewriting without a backup",
      );
      assert.match(result.stderr, /Declined\. Repair aborted/);
      await assert.rejects(() => fs.stat(filePath), { code: "ENOENT" });
      const corruptBackups = (await fs.readdir(dir)).filter((e) =>
        e.startsWith("config.json.corrupt-"),
      );
      assert.deepEqual(corruptBackups, []);
    });
  });

  it("cancel at the provider checklist after backup discloses absent config and restore command", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{cancel-at-checklist\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(
        await fs.readFile(backupPath, "utf8"),
        corruptBytes,
        "the .bak backup keeps the exact original corrupt bytes",
      );
      await assert.rejects(() => fs.stat(filePath), { code: "ENOENT" });
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /config\.json is currently absent/);
      assert.match(result.stderr, /scoutline is unconfigured/);
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
      assert.ok(
        result.stderr.includes(`cp '${backupPath}' '${filePath}'`),
        "stderr gives the exact shell-quoted restore command from the .bak path",
      );
    });
  });

  it("absent-config restore command quotes config paths containing spaces", async (t) => {
    await withTempDir(t, async (dir) => {
      const spacedDir = path.join(dir, "My Config");
      await fs.mkdir(spacedDir, { recursive: true });
      const filePath = path.join(spacedDir, "config.json");
      const corruptBytes = "{cancel-with-spaced-path\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      await assert.rejects(() => fs.stat(filePath), { code: "ENOENT" });
      assert.ok(
        result.stderr.includes(`cp '${backupPath}' '${filePath}'`),
        "restore command shell-quotes both spaced paths",
      );
      assert.ok(
        !result.stderr.includes(`cp ${backupPath} ${filePath}`),
        "restore command must not emit unquoted spaced paths",
      );
    });
  });

  it("absent-config restore command escapes single quotes in config paths", async (t) => {
    await withTempDir(t, async (dir) => {
      const quotedDir = path.join(dir, "Alice's Config");
      await fs.mkdir(quotedDir, { recursive: true });
      const filePath = path.join(quotedDir, "config.json");
      const corruptBytes = "{cancel-with-quoted-path\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;
      const shellQuoted = (value) => `'${value.replaceAll("'", "'\\''")}'`;

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      assert.ok(
        result.stderr.includes(`cp ${shellQuoted(backupPath)} ${shellQuoted(filePath)}`),
        "restore command escapes single quotes with POSIX shell quoting",
      );
    });
  });

  it("cancel after the agentRules minimal write discloses the partial config and backup path", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{cancel-after-agent-rules\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(path.join(home, ".claude"), { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          if (/Register scoutline with claude/.test(message)) return false;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(written.providers, {});
      assert.equal(written.agentRules?.claude, false);
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /only partial agentRules settings/);
      assert.match(result.stderr, /not a full provider config/);
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("final write failure after backup discloses the absent config and backup path", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{final-write-fails\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const baseStore = createDefaultConfigStore({ filePath });
      const store = {
        ...baseStore,
        async write() {
          throw new Error("simulated write failure");
        },
      };

      const recorded = createRepairPrompts();
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
        configStore: store,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      await assert.rejects(() => fs.stat(filePath), { code: "ENOENT" });
      assert.match(result.stderr, /Failed to write config: simulated write failure/);
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /config\.json is currently absent/);
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("a thrown error inside the fresh flow still discloses the backup and rethrows unchanged", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{flow-throws\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(path.join(home, ".claude"), { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const originalError = new Error("simulated agent write throw");
      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const baseStore = createDefaultConfigStore({ filePath });
      const store = {
        ...baseStore,
        async write() {
          throw originalError;
        },
      };

      const recorded = createRepairPrompts();
      const { deps, stderrChunks } = createInitDeps({
        descriptors: [],
        prompts: recorded.prompts,
        configStore: store,
        agentRegistrationRoots: { home, configRoot },
      });

      await assert.rejects(
        () => handleInitWithHelp([], deps),
        (error) => error === originalError,
        "the original error must be rethrown unchanged",
      );
      const stderr = stderrChunks.join("");
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      await assert.rejects(() => fs.stat(filePath), { code: "ENOENT" });
      assert.match(stderr, /init did not complete after backing up/);
      assert.match(stderr, /config\.json is currently absent/);
      assert.ok(stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("cancel after backup when a concurrent valid config appears discloses it was left untouched", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{concurrent-valid-appears\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;
      const concurrentValue = ["concurrent", "valid", "fixture"].join("-");
      const concurrentConfig = {
        version: 1,
        providers: { zai: { apiKey: concurrentValue, onboarded: true } },
      };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        await fs.writeFile(filePath, JSON.stringify(concurrentConfig, null, 2), "utf8");
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      const live = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.equal(live.providers.zai.apiKey, concurrentValue);
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /A populated config\.json now exists/);
      assert.match(result.stderr, /left untouched/);
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("cancel after backup with an empty agentRules object discloses the minimal config state", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{empty-agent-rules\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;
      const minimalConfig = { version: 1, providers: {}, agentRules: {} };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        await fs.writeFile(filePath, JSON.stringify(minimalConfig, null, 2), "utf8");
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /minimal config with no providers/);
      assert.ok(
        !/partial agentRules settings/.test(result.stderr),
        "an empty agentRules object has no recorded choices and is not partial settings",
      );
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("cancel after backup with a corrupt live config discloses the undetermined state", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{still-corrupt-after-backup\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const baseStore = createDefaultConfigStore({ filePath });
      let backedUp = false;
      const store = {
        ...baseStore,
        async backupCorrupt(src, dst) {
          const ok = await baseStore.backupCorrupt(src, dst);
          if (ok) backedUp = true;
          return ok;
        },
        async inspect() {
          if (backedUp) {
            // Simulate a live config that becomes corrupt/unreadable mid-flow.
            return {
              status: "corrupt",
              filePath,
              error: new Error("simulated unreadable config"),
            };
          }
          return baseStore.inspect();
        },
      };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
        configStore: store,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      assert.match(result.stderr, /init did not complete after backing up/);
      assert.match(result.stderr, /could not be confirmed clean\/unchanged/);
      assert.ok(result.stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("cancel after backup when inspect throws discloses the undetermined state with backup path", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{inspect-throws-after-backup\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const { createDefaultConfigStore } = await import("../dist/commands/init.js");
      const baseStore = createDefaultConfigStore({ filePath });
      let inspectCalls = 0;
      const store = {
        ...baseStore,
        async inspect() {
          inspectCalls += 1;
          if (inspectCalls > 1) throw new Error("simulated inspect failure");
          return baseStore.inspect();
        },
      };

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return true;
          throw new Error("unexpected confirm after repair: " + message);
        },
      });
      recorded.prompts.checkbox = async () => {
        throw new Error("cancel at provider checklist");
      };
      const { deps, stderrChunks } = createInitDeps({
        descriptors: [],
        prompts: recorded.prompts,
        configStore: store,
      });

      const status = await handleInitWithHelp([], deps);
      const stderr = stderrChunks.join("");
      assert.equal(status, 1);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      assert.match(stderr, /init did not complete after backing up/);
      assert.match(stderr, /could not be confirmed clean\/unchanged/);
      assert.ok(stderr.includes(backupPath), "stderr names the .bak path");
    });
  });

  it("successful fresh flow after backup emits no post-backup failure disclosure", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{successful-repair\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");
      const backupPath = `${filePath}.corrupt-${FIXED_NOW}.bak`;

      const recorded = createRepairPrompts();
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 0);
      assert.equal(await fs.readFile(backupPath, "utf8"), corruptBytes);
      const written = JSON.parse(await fs.readFile(filePath, "utf8"));
      assert.deepEqual(written.providers, {});
      assert.ok(
        !/init did not complete after backing up/.test(result.stderr),
        "a successful repair must not emit the post-backup failure disclosure",
      );
    });
  });

  it("declining repair creates no backup and emits no post-backup failure disclosure", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const corruptBytes = "{decline-no-disclosure\n";
      await fs.writeFile(filePath, corruptBytes, "utf8");
      const home = path.join(dir, "home");
      await fs.mkdir(home, { recursive: true });
      const configRoot = path.join(dir, "config-root");

      const recorded = createRepairPrompts({
        onConfirm: (message) => {
          if (/Back up the corrupt config/.test(message)) return false;
          throw new Error("unexpected confirm after declining repair: " + message);
        },
      });
      const result = await runInitMain({
        filePath,
        home,
        configRoot,
        prompts: recorded.prompts,
      });

      assert.equal(result.status, 1);
      assert.equal(await fs.readFile(filePath, "utf8"), corruptBytes);
      const corruptBackups = (await fs.readdir(dir)).filter((e) =>
        e.startsWith("config.json.corrupt-"),
      );
      assert.deepEqual(corruptBackups, []);
      assert.ok(
        !/init did not complete after backing up/.test(result.stderr),
        "declining before backup must not emit the post-backup failure disclosure",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// T3b — Stale-env-after-import warning
// ---------------------------------------------------------------------------

describe("init env-import: stale-env-after-import warning (T3b edge case)", () => {
  it("importing an env key warns that env precedence keeps winning at runtime", async (t) => {
    await withTempDir(t, async (dir) => {
      const filePath = path.join(dir, "config.json");
      const zai = makeFakeDescriptor({ id: "zai", behaviour: "resolve" });

      const script = createScriptedPrompts();
      script.queueCheckbox(["zai"]);
      // Accept env import.
      script.queueConfirm(true);
      script.queueConfirm(true); // fallback
      script.queueConfirm(true); // journal (T7)
      script.queueConfirm(true); // fusion (T6)

      const realStore = await import("../dist/lib/config-store.js");
      const store = {
        async inspect() {
          return realStore.inspectConfig({ filePath });
        },
        async write(config, options) {
          await realStore.writeConfig(config, { filePath, ...options });
        },
      };

      const { deps, stderrChunks } = createInitDeps({
        descriptors: [zai.descriptor],
        prompts: script.prompts,
        configStore: store,
        env: { Z_AI_API_KEY: "env-imported-key" },
      });

      const prior = process.env.Z_AI_API_KEY;
      delete process.env.Z_AI_API_KEY;
      try {
        script.queueSelect(undefined); // Explicitly skip judge setup.
        const status = await handleInitWithHelp([], deps);
        assert.strictEqual(status, 0);
        const joined = stderrChunks.join("");
        // T3b: the stale-env warning names the env var and explains
        // precedence (env > file at runtime).
        assert.match(joined, /env precedence/i);
        assert.match(joined, /Z_AI_API_KEY/);
      } finally {
        if (prior !== undefined) process.env.Z_AI_API_KEY = prior;
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Routing-table plan, Ticket 7 — re-config routing editor
// ---------------------------------------------------------------------------

describe("init re-config: routing editor", () => {
  it("adds routing lines and persists (warn-and-drop keeps valid lines)", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("search: tavily, tavlly, brave");
    script.queueInput("crawl: firecrawl");
    script.queueInput(""); // blank line finishes
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0].config.routing, {
      search: ["tavily", "brave"],
      crawl: ["firecrawl"],
    });
  });

  it("normalizes mixed-case capability keys like provider ids", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("Search: TAVILY");
    script.queueInput(""); // blank line finishes
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(writes[0].config.routing, { search: ["tavily"] });
  });

  it("an empty value after the colon removes the capability entry", async () => {
    const initial = {
      version: 1,
      providers: { zai: { apiKey: "key" } },
      routing: { search: ["tavily"], crawl: ["firecrawl"] },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("search:");
    script.queueInput("");
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    const writes = store.getWrites();
    assert.deepStrictEqual(writes[0].config.routing, { crawl: ["firecrawl"] });
  });

  it("removing the last entry drops the routing key entirely", async () => {
    const initial = {
      version: 1,
      providers: { zai: { apiKey: "key" } },
      routing: { search: ["tavily"] },
    };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("search:");
    script.queueInput("");
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    await handleInitWithHelp([], deps);
    const writes = store.getWrites();
    assert.strictEqual(writes[0].config.routing, undefined);
    assert.ok(!("routing" in writes[0].config));
  });

  it("unknown capability lines are skipped, not stored", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("serch: tavily");
    script.queueInput("search: brave");
    script.queueInput("");
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    await handleInitWithHelp([], deps);
    const writes = store.getWrites();
    assert.deepStrictEqual(writes[0].config.routing, { search: ["brave"] });
  });

  it("a line with no colon is skipped with a warning", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInput("tavily");
    script.queueInput("search: brave");
    script.queueInput("");
    script.queueSelect("cancel");

    const { deps } = createInitDeps({ descriptors: [], prompts: script.prompts, configStore: store });
    await handleInitWithHelp([], deps);
    const writes = store.getWrites();
    assert.deepStrictEqual(writes[0].config.routing, { search: ["brave"] });
  });

  it("cancel on the first input prompt loops back without writing", async () => {
    const initial = { version: 1, providers: { zai: { apiKey: "key" } } };
    const store = createFakeConfigStore({ initial });
    const script = createScriptedPrompts();
    script.queueSelect("edit-routing");
    script.queueInputCancel();
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });
    const status = await handleInitWithHelp([], deps);
    assert.strictEqual(status, 0);
    assert.strictEqual(store.getWrites().length, 0);
  });
});

// ---------------------------------------------------------------------------
// Re-config menu: keyless science rows (onboarded true, no usable
// apiKey). Review pins: keyless rows are VISIBLE in the status line,
// REMOVABLE via remove-provider (choice name carries " (keyless)"),
// EXCLUDED from add-provider eligibility, and never offered for
// key-editing; a keyless ADD persists a row without an apiKey field.
// ---------------------------------------------------------------------------

describe("init re-config: keyless rows are visible, removable, and out of add/edit flows", () => {
  function keylessArxivConfig() {
    return { version: 1, providers: { arxiv: { onboarded: true } } };
  }

  function keylessFakeDescriptor(id, canonicalEnvVar) {
    return makeFakeDescriptor({
      id,
      credentialEnvVars: [],
      canonicalEnvVar,
      behaviour: "resolve",
    });
  }

  it("status line shows keyless rows after the keyed list; edit-key is not offered when no keyed rows exist", async () => {
    const script = createScriptedPrompts();
    const store = createFakeConfigStore({ initial: keylessArxivConfig() });
    script.queueSelect("cancel");
    const { deps, stderrChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    // GROUND: review (a) — a keyless science seat must appear in the
    // reconfig status line as "keyless: <ids>"; the pre-fix defect
    // rendered an empty configured set ("none") for it.
    assert.match(stderrChunks.join(""), /Providers configured: keyless: arxiv\./);
    // GROUND: review (d) — edit-key requires a keyed row; with only
    // keyless rows the choice must not be offered at all.
    const menu = script.calls.select.find((c) => /What would you like to do\?/.test(c.message));
    assert.ok(menu, "reconfig menu rendered");
    assert.equal(
      menu.choices.some((choice) => choice.value === "edit-key"),
      false,
      "edit-key must not be offered for a keyless-only config",
    );
    assert.strictEqual(store.getWrites().length, 0);
  });

  it("remove-provider lists the keyless row with the (keyless) suffix and removal deletes it", async () => {
    const store = createFakeConfigStore({ initial: keylessArxivConfig() });
    const script = createScriptedPrompts();
    script.queueSelect("remove-provider");
    script.queueSelect("arxiv");
    script.queueConfirm(true); // confirm removal
    script.queueSelect("cancel"); // menu loops back → exit

    const { deps, stdoutChunks } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    // GROUND: review (b) — the remove choice names the row kind so the
    // user can tell a keyless seat from a keyed one before deleting.
    const removePrompt = script.calls.select.find((c) => /Remove which provider\?/.test(c.message));
    assert.ok(removePrompt, "remove prompt rendered");
    const arxivChoice = removePrompt.choices.find((choice) => choice.value === "arxiv");
    assert.ok(arxivChoice, "keyless row is offered for removal");
    assert.match(arxivChoice.name, /arXiv \(keyless\)/);
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    assert.ok(
      !writes[0].config.providers.arxiv,
      "the keyless row is deleted from the written config",
    );
    assert.match(stdoutChunks.join(""), /arXiv: removed/i);
  });

  it("add-provider does not offer an already-seated keyless row", async () => {
    const store = createFakeConfigStore({ initial: keylessArxivConfig() });
    const script = createScriptedPrompts();
    script.queueSelect("add-provider");
    script.queueSelectCancel(); // back out of the add flow
    script.queueSelect("cancel"); // menu loops back → exit

    const arxiv = keylessFakeDescriptor("arxiv", "__ARXIV_NONE__");
    const zai = makeFakeDescriptor({ id: "zai" });
    const { deps } = createInitDeps({
      descriptors: [arxiv.descriptor, zai.descriptor],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    // GROUND: review (c) — eligibility excludes BOTH row kinds; a
    // keyless seat already in the config must not be re-onboarded.
    const addPrompt = script.calls.select.find((c) => /Add which provider\?/.test(c.message));
    assert.ok(addPrompt, "add prompt rendered");
    assert.equal(
      addPrompt.choices.some((choice) => choice.value === "arxiv"),
      false,
      "keyless arxiv must not be offered for adding",
    );
    assert.ok(
      addPrompt.choices.some((choice) => choice.value === "zai"),
      "unseated providers stay eligible",
    );
    assert.strictEqual(store.getWrites().length, 0);
  });

  it("add-provider offers the keyless default for openalex/pubmed (review round 6)", async () => {
    // GROUND: review round 6 — reconfig's add-provider walked the
    // KEYED flow for the keyless-by-default science seats with an
    // upgrade env var (openalex/pubmed), so declining the key
    // skipped the add entirely. The keyless confirm now precedes the
    // keyed ask; answering yes probes keyless and writes the row
    // without an apiKey.
    const store = createFakeConfigStore({
      initial: { version: 1, providers: { arxiv: { onboarded: true } } },
    });
    const script = createScriptedPrompts();
    script.queueSelect("add-provider");
    script.queueSelect("openalex");
    script.queueConfirm(true); // keyless default: yes
    script.queueSelect("cancel"); // menu loops back → exit
    const openalexFake = {
      id: "openalex",
      credentialEnvVars: ["OPENALEX_API_KEY"],
      isConfigured: () => false,
      capabilities: () => new Set(["science.search", "science.get", "diagnostics"]),
      create: () => ({ diagnostics: { async invoke() { return undefined; } } }),
    };
    const { deps, stdoutChunks } = createInitDeps({
      descriptors: [openalexFake],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    const confirm = script.calls.confirm.find((c) => /keyless/.test(c.message));
    assert.ok(confirm, "the keyless-default confirm fired before any key ask");
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1, "one write");
    assert.ok(writes[0].config.providers.openalex, "openalex row written");
    assert.strictEqual(
      writes[0].config.providers.openalex.apiKey,
      undefined,
      "keyless add persists without an apiKey",
    );
    assert.match(stdoutChunks.join(""), /OpenAlex: added keyless/);
  });

  it("adding a keyless provider persists the row WITHOUT an apiKey field", async () => {
    const store = createFakeConfigStore({ initial: keylessArxivConfig() });
    const script = createScriptedPrompts();
    script.queueSelect("add-provider");
    script.queueSelect("crossref"); // unseated keyless supplier
    // No key prompts on the keyless branch: the diagnostics probe IS
    // the verify step. The menu loops back → cancel.
    script.queueSelect("cancel");

    const arxiv = keylessFakeDescriptor("arxiv", "__ARXIV_NONE__");
    const crossref = keylessFakeDescriptor("crossref", "__CROSSREF_NONE__");
    const { deps, stdoutChunks } = createInitDeps({
      descriptors: [arxiv.descriptor, crossref.descriptor],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    assert.equal(script.calls.password.length, 0, "keyless add prompts for no key");
    assert.equal(crossref.invokes.length, 1, "one keyless probe (verify-then-save)");
    const writes = store.getWrites();
    assert.strictEqual(writes.length, 1);
    const row = writes[0].config.providers.crossref;
    // GROUND: review — a keyless ADD must persist the same shape the
    // fresh-flow keyless branch writes: onboarded, verified, no apiKey.
    assert.ok(row, "crossref record written");
    assert.equal(row.apiKey, undefined, "keyless add persists without an apiKey field");
    assert.equal(row.onboarded, true);
    assert.equal(row.verification?.status, "verified");
    assert.ok(writes[0].config.providers.arxiv, "the seated keyless row is undisturbed");
    assert.match(stdoutChunks.join(""), /Crossref: added/i);
  });

  it("edit-key lists only keyed rows — a keyless row is never offered for key editing", async () => {
    const store = createFakeConfigStore({
      initial: {
        version: 1,
        providers: { zai: { apiKey: "zai-key" }, arxiv: { onboarded: true } },
      },
    });
    const script = createScriptedPrompts();
    script.queueSelect("edit-key");
    script.queueSelectCancel(); // back out of key editing
    script.queueSelect("cancel");

    const { deps } = createInitDeps({
      descriptors: [],
      prompts: script.prompts,
      configStore: store,
    });

    const status = await handleInitWithHelp([], deps);

    assert.strictEqual(status, 0);
    // GROUND: review (d) — edit-key lists ONLY keyed rows; there is
    // nothing to edit on a keyless seat.
    const editPrompt = script.calls.select.find((c) =>
      /Edit which provider's key\?/.test(c.message),
    );
    assert.ok(editPrompt, "edit-key prompt rendered");
    assert.ok(
      editPrompt.choices.some((choice) => choice.value === "zai"),
      "keyed row is editable",
    );
    assert.equal(
      editPrompt.choices.some((choice) => choice.value === "arxiv"),
      false,
      "keyless row must not be offered for key editing",
    );
    assert.strictEqual(store.getWrites().length, 0);
  });
});
