import test from "node:test";
import assert from "node:assert/strict";

import { readFile } from "node:fs/promises";

import { runCli, runMatrix } from "../scripts/live-judge-check.mjs";

const ENV = {
  OPENROUTER_API_KEY: "or-test-credential",
  TYPESAFE_API_KEY: "ts-test-credential",
};

function judgedEnvelope(operation, {
  trusted = true,
  rawSupport = operation === "extraction" ? 0.97 : undefined,
  metadata = {
    elapsedMs: 12.5,
    usage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 2 },
  },
} = {}) {
  const record = {
    trusted,
    ...(trusted ? {} : { reason: "support_unknown" }),
    assessments: [rawSupport === undefined ? {} : { rawSupport }],
    metadata,
  };
  const requirements = {
    field: {
      status: trusted ? "satisfied" : "unresolved",
      attemptedRecords: [record],
    },
  };
  const status = trusted ? "complete" : "partial";
  const usage = { judgeCalls: 1, candidateJudgeCalls: operation === "extraction" ? 1 : 0 };
  if (operation === "requirements") {
    return { kind: "requirements-investigation", status, requirements, usage };
  }
  if (operation === "extraction") {
    return {
      kind: "manifest-extraction",
      result: { status, assessment: "semantic", requirements, usage },
    };
  }
  return {
    kind: "evidence-comparison",
    status,
    engine: { status, assessment: "semantic", requirements, usage },
  };
}

function witnesses(overrides = {}) {
  const calls = [];
  const fetches = [];
  return {
    calls,
    fetches,
    deps: {
      env: ENV,
      invoke: async (call) => {
        calls.push(call);
        return { code: 0, stdout: "", stderr: "", parsed: {} };
      },
      judgeFetch: async (...args) => {
        fetches.push(args);
        throw new Error("unexpected judge fetch");
      },
      ...overrides,
    },
  };
}

test("omitted opt-in reaches neither invocation nor transport", async () => {
  const { calls, fetches, deps } = witnesses();
  await assert.rejects(
    runMatrix({ run: false, consentTransmit: true, ci: false }, deps),
    /--run/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("opt-in without transmission consent reaches neither invocation nor transport", async () => {
  const { calls, fetches, deps } = witnesses();
  await assert.rejects(
    runMatrix({ run: true, consentTransmit: false, ci: false }, deps),
    /--consent-transmit/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("CI refuses execution even with opt-in, consent, and credentials", async () => {
  const { calls, fetches, deps } = witnesses();
  await assert.rejects(
    runMatrix({ run: true, consentTransmit: true, ci: true }, deps),
    /CI/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("a missing selected-route credential refuses the whole matrix before transport", async () => {
  const { calls, fetches, deps } = witnesses({
    env: { OPENROUTER_API_KEY: "or-test-credential" },
  });
  await assert.rejects(
    runMatrix({ run: true, consentTransmit: true, ci: false }, deps),
    /TYPESAFE_API_KEY/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("whitespace-only selected-route credentials refuse before transport", async () => {
  const { calls, fetches, deps } = witnesses({
    env: { OPENROUTER_API_KEY: " \t\n", TYPESAFE_API_KEY: "ts-test-credential" },
  });
  await assert.rejects(
    runMatrix(
      {
        run: true,
        consentTransmit: true,
        ci: false,
        profiles: ["openrouter:typesafe/jev-1.14"],
        operations: ["requirements"],
      },
      deps,
    ),
    /OPENROUTER_API_KEY/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("an unsupported profile refuses before transport", async () => {
  const { calls, fetches, deps } = witnesses();
  await assert.rejects(
    runMatrix(
      {
        run: true,
        consentTransmit: true,
        ci: false,
        profiles: ["openrouter:not-a-profile"],
        operations: ["requirements"],
      },
      deps,
    ),
    /Unsupported judge model/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("an unsupported operation refuses before transport", async () => {
  const { calls, fetches, deps } = witnesses();
  await assert.rejects(
    runMatrix(
      {
        run: true,
        consentTransmit: true,
        ci: false,
        profiles: ["openrouter:typesafe/jev-1.14"],
        operations: ["audit"],
      },
      deps,
    ),
    /Unsupported operation/,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetches.length, 0);
});

test("the default matrix selects three authoritative profiles times three operations", async () => {
  const { calls, deps } = witnesses();
  const report = await runMatrix(
    { run: true, consentTransmit: true, ci: false },
    deps,
  );

  assert.deepEqual(
    calls.map(({ profile, operation }) => [`${profile.route}:${profile.model}`, operation]),
    [
      ["openrouter:typesafe/jev-1.14", "requirements"],
      ["openrouter:typesafe/jev-1.14", "extraction"],
      ["openrouter:typesafe/jev-1.14", "comparison"],
      ["openrouter:liquid/d1.2", "requirements"],
      ["openrouter:liquid/d1.2", "extraction"],
      ["openrouter:liquid/d1.2", "comparison"],
      ["typesafe:jev-1.14.0", "requirements"],
      ["typesafe:jev-1.14.0", "extraction"],
      ["typesafe:jev-1.14.0", "comparison"],
    ],
  );
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.rows.length, 9);
});

test("repeatable route and operation selection narrows the matrix", async () => {
  const { calls, deps } = witnesses();
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:liquid/d1.2", "openrouter:liquid/d1.2"],
      operations: ["extraction", "extraction"],
    },
    deps,
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].profile.route, "openrouter");
  assert.equal(calls[0].profile.model, "liquid/d1.2");
  assert.equal(calls[0].operation, "extraction");
  assert.equal(report.rows.length, 1);
});

test("matrix rows report actual acceptance and telemetry for every operation", async () => {
  const { deps } = witnesses({
    invoke: async ({ operation }) => ({
      code: 0,
      stdout: "",
      stderr: "",
      parsed: judgedEnvelope(operation),
    }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
    },
    deps,
  );

  for (const row of report.rows) {
    assert.equal(row.outcome, "complete");
    assert.deepEqual(row.acceptance, {
      status: "accepted",
      acceptedRecords: 1,
      unacceptedRecords: 0,
      reasons: [],
    });
    assert.equal(row.latencyMs.judgeStatus, "available");
    assert.equal(row.latencyMs.judge, 12.5);
    assert.equal(typeof row.latencyMs.wall, "number");
    assert.deepEqual(row.tokenUsage, {
      status: "available",
      inputTokens: 20,
      outputTokens: 5,
      reasoningTokens: 2,
    });
  }
  assert.deepEqual(report.rows[0].rawSupport, { status: "not-applicable", values: [] });
  assert.deepEqual(report.rows[1].rawSupport, { status: "available", values: [0.97] });
  assert.deepEqual(report.rows[2].rawSupport, { status: "not-applicable", values: [] });
});

test("missing telemetry and rawSupport stay explicitly unavailable", async () => {
  const { deps } = witnesses({
    invoke: async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      parsed: judgedEnvelope("extraction", { rawSupport: null, metadata: {} }),
    }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
      operations: ["extraction"],
    },
    deps,
  );

  assert.deepEqual(report.rows[0].rawSupport, { status: "unavailable", values: [] });
  assert.deepEqual(report.rows[0].latencyMs, {
    wall: report.rows[0].latencyMs.wall,
    judgeStatus: "unavailable",
    judge: null,
  });
  assert.deepEqual(report.rows[0].tokenUsage, {
    status: "unavailable",
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: null,
  });
});

test("structural extraction records do not count as semantic judgments", async () => {
  const parsed = judgedEnvelope("extraction");
  parsed.result.requirements.field.attemptedRecords.push({
    trusted: true,
    assessments: [{ value: "2.4.0" }],
    metadata: { kind: "extraction", elapsedMs: 999 },
  });
  const { deps } = witnesses({
    invoke: async () => ({ code: 0, stdout: "", stderr: "", parsed }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
      operations: ["extraction"],
    },
    deps,
  );

  assert.deepEqual(report.rows[0].acceptance, {
    status: "accepted",
    acceptedRecords: 1,
    unacceptedRecords: 0,
    reasons: [],
  });
  assert.equal(report.rows[0].latencyMs.judge, 12.5);
  assert.deepEqual(report.rows[0].tokenUsage, {
    status: "available",
    inputTokens: 20,
    outputTokens: 5,
    reasoningTokens: 2,
  });
});

test("any observed token field makes incomplete telemetry partial", async () => {
  const { deps } = witnesses({
    invoke: async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      parsed: judgedEnvelope("extraction", { metadata: { usage: { reasoningTokens: 2 } } }),
    }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
      operations: ["extraction"],
    },
    deps,
  );

  assert.deepEqual(report.rows[0].tokenUsage, {
    status: "partial",
    inputTokens: null,
    outputTokens: null,
    reasoningTokens: 2,
  });
});

test("an indeterminate partial row records its reason without becoming a harness failure", async () => {
  const { deps } = witnesses({
    invoke: async () => ({
      code: 1,
      stdout: "",
      stderr: "",
      parsed: judgedEnvelope("extraction", { trusted: false, rawSupport: 0.5 }),
    }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:liquid/d1.2"],
      operations: ["extraction"],
    },
    deps,
  );

  assert.equal(report.failed, false);
  assert.equal(report.rows[0].outcome, "partial");
  assert.deepEqual(report.rows[0].acceptance, {
    status: "not-accepted",
    acceptedRecords: 0,
    unacceptedRecords: 1,
    reasons: ["support_unknown"],
  });
  assert.deepEqual(report.rows[0].rawSupport, { status: "available", values: [0.5] });
});

test("a failed row is sanitized and later rows still run", async () => {
  const { deps } = witnesses({
    invoke: async ({ operation }) => {
      if (operation === "requirements") {
        throw new Error(`transport leaked ${ENV.OPENROUTER_API_KEY} and ${ENV.TYPESAFE_API_KEY}`);
      }
      return {
        code: 0,
        stdout: "",
        stderr: "",
        parsed: judgedEnvelope(operation),
      };
    },
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
      operations: ["requirements", "extraction"],
    },
    deps,
  );

  assert.equal(report.rows.length, 2);
  assert.equal(report.failed, true);
  assert.equal(report.rows[0].outcome, "failed");
  assert.equal(report.rows[0].exitCode, null);
  assert.equal(report.rows[1].outcome, "complete");
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(ENV.OPENROUTER_API_KEY), false);
  assert.equal(serialized.includes(ENV.TYPESAFE_API_KEY), false);
  assert.match(report.rows[0].error.message, /transport leaked/);
});

test("an error envelope is sanitized and marked failed", async () => {
  const { deps } = witnesses({
    invoke: async () => ({
      code: 2,
      stdout: "",
      stderr: "",
      parsed: { error: { code: "TRANSPORT_ERROR", message: `bad ${ENV.OPENROUTER_API_KEY}` } },
    }),
  });
  const report = await runMatrix(
    {
      run: true,
      consentTransmit: true,
      ci: false,
      profiles: ["openrouter:typesafe/jev-1.14"],
      operations: ["requirements"],
    },
    deps,
  );

  assert.equal(report.rows[0].outcome, "failed");
  assert.equal(report.rows[0].exitCode, 2);
  assert.equal(report.rows[0].error.code, "TRANSPORT_ERROR");
  assert.equal(JSON.stringify(report).includes(ENV.OPENROUTER_API_KEY), false);
});

test("real investigation commands run the full matrix with fake judge transport only", async () => {
  const snapshots = {
    "typesafe/jev-1.14": "typesafe/jev-1.14-20261014",
    "liquid/d1.2": "liquid/d1.2-20261116",
    "jev-1.14.0": "jev-1.14.0",
  };
  const requests = [];
  const judgeFetch = async (url, init) => {
    const body = JSON.parse(String(init.body));
    requests.push({ url: String(url), body });
    return Response.json({
      model: snapshots[body.model],
      answers: Object.fromEntries(
        Object.keys(body.questions).map((id) => [
          id,
          { type: "noul", noul: id.endsWith("c") ? 0.05 : 0.95 },
        ]),
      ),
      usage: { input_tokens: 11, output_tokens: 7 },
    });
  };

  const report = await runMatrix(
    { run: true, consentTransmit: true, ci: false },
    { env: ENV, judgeFetch },
  );

  assert.equal(report.failed, false, JSON.stringify(report, null, 2));
  assert.equal(report.rows.length, 9);
  for (const row of report.rows) {
    assert.equal(row.outcome, "complete", JSON.stringify(row));
    assert.equal(row.acceptance.status, "accepted", JSON.stringify(row));
    const tokenBearingCalls = row.operation === "extraction" ? 2 : 1;
    assert.equal(row.tokenUsage.status, "available", JSON.stringify(row));
    assert.equal(row.tokenUsage.inputTokens, 11 * tokenBearingCalls, JSON.stringify(row));
    assert.equal(row.tokenUsage.outputTokens, 7 * tokenBearingCalls, JSON.stringify(row));
  }
  assert.deepEqual(
    [...new Set(requests.map(({ url }) => url))].sort(),
    ["https://api.typesafe.ai/v1/systemone", "https://openrouter.ai/api/v1/systemone"],
  );
  assert.deepEqual(
    [...new Set(requests.map(({ body }) => body.model))].sort(),
    ["jev-1.14.0", "liquid/d1.2", "typesafe/jev-1.14"],
  );
  assert.equal(JSON.stringify(report).includes(ENV.OPENROUTER_API_KEY), false);
  assert.equal(JSON.stringify(report).includes(ENV.TYPESAFE_API_KEY), false);
});

test("CLI help wins over run flags and never invokes the matrix", async () => {
  let calls = 0;
  const result = await runCli(["--run", "--consent-transmit", "--help"], {
    env: ENV,
    runMatrix: async () => {
      calls += 1;
      return { schemaVersion: 1, rows: [], failed: false };
    },
  });

  assert.equal(result.code, 0);
  assert.equal(calls, 0);
  assert.match(result.stdout, /--consent-transmit/);
  assert.equal(result.stderr, "");
});

test("CLI parses repeatable selectors and writes the matrix as JSON stdout", async () => {
  let received;
  const report = { schemaVersion: 1, rows: [], failed: false };
  const result = await runCli(
    [
      "--run",
      "--consent-transmit",
      "--profile", "openrouter:liquid/d1.2",
      "--profile", "typesafe:jev-1.14.0",
      "--operation", "extraction",
      "--operation", "comparison",
    ],
    {
      env: ENV,
      runMatrix: async (options) => {
        received = options;
        return report;
      },
    },
  );

  assert.deepEqual(received, {
    run: true,
    consentTransmit: true,
    ci: false,
    profiles: ["openrouter:liquid/d1.2", "typesafe:jev-1.14.0"],
    operations: ["extraction", "comparison"],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), report);
  assert.equal(result.stderr, "");
});

test("CLI accepts equals-form profile and operation selectors", async () => {
  let received;
  const report = { schemaVersion: 1, rows: [], failed: false };
  const result = await runCli(
    [
      "--run",
      "--consent-transmit",
      "--profile=openrouter:liquid/d1.2",
      "--operation=extraction",
    ],
    {
      env: ENV,
      runMatrix: async (options) => {
        received = options;
        return report;
      },
    },
  );

  assert.deepEqual(received, {
    run: true,
    consentTransmit: true,
    ci: false,
    profiles: ["openrouter:liquid/d1.2"],
    operations: ["extraction"],
  });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), report);
});

test("CLI rejects an empty equals-form selector before matrix invocation", async () => {
  let calls = 0;
  const result = await runCli(["--run", "--consent-transmit", "--profile="], {
    env: ENV,
    runMatrix: async () => {
      calls += 1;
      return { schemaVersion: 1, rows: [], failed: false };
    },
  });

  assert.equal(result.code, 2);
  assert.equal(calls, 0);
  assert.match(result.stderr, /--profile requires a value/);
});

test("CLI returns exit 1 for a completed matrix containing failed rows", async () => {
  const report = { schemaVersion: 1, rows: [], failed: true };
  const result = await runCli(["--run", "--consent-transmit"], {
    env: ENV,
    runMatrix: async () => report,
  });
  assert.equal(result.code, 1);
  assert.deepEqual(JSON.parse(result.stdout), report);
});

test("CLI failure paths mask credentials", async () => {
  const result = await runCli(["--run", "--consent-transmit"], {
    env: ENV,
    runMatrix: async () => {
      throw new Error(`failure ${ENV.OPENROUTER_API_KEY} ${ENV.TYPESAFE_API_KEY}`);
    },
  });
  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.includes(ENV.OPENROUTER_API_KEY), false);
  assert.equal(result.stderr.includes(ENV.TYPESAFE_API_KEY), false);
  assert.match(result.stderr, /failure/);
});

test("release examples enter the package directory before naming the script", async () => {
  const guide = await readFile(new URL("../../../RELEASING.md", import.meta.url), "utf8");
  const commands = guide.match(/(?:cd packages\/scoutline && )?node scripts\/live-judge-check\.mjs/g) ?? [];
  assert.deepEqual(commands, [
    "cd packages/scoutline && node scripts/live-judge-check.mjs",
    "cd packages/scoutline && node scripts/live-judge-check.mjs",
  ]);
});

test("offline and live-release modes do not invoke the standalone live judge CLI", async () => {
  // The fake-transport test file itself is intentionally offline-selected by
  // the glob. Pin only direct selection of the standalone live CLI.
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const runner = await readFile(new URL("../scripts/run-tests.mjs", import.meta.url), "utf8");
  for (const command of Object.values(manifest.scripts)) {
    assert.equal(command.includes("live-judge-check.mjs"), false);
  }
  assert.equal(runner.includes("live-judge-check"), false);
});
