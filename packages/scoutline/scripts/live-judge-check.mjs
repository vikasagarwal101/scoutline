#!/usr/bin/env node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { main } from "../dist/index.js";
import { judgeDescriptor, judgeRouteEnvVar } from "../dist/lib/judge-config.js";
import { redactSecrets } from "../dist/lib/redact.js";

export const DEFAULT_PROFILES = Object.freeze([
  "openrouter:typesafe/jev-1.14",
  "openrouter:liquid/d1.2",
  "typesafe:jev-1.14.0",
]);
export const DEFAULT_OPERATIONS = Object.freeze(["requirements", "extraction", "comparison"]);

const TAVILY_SEARCH = "https://api.tavily.com/search";
const TAVILY_EXTRACT = "https://api.tavily.com/extract";
const FIXTURE_URL = "https://example.org/scoutline-release-verification/fixture";
const FIXTURE_SOURCE = "ExampleApp Community 2.4.0 on Linux supports CSV export under MIT.";
const REQUIREMENTS = {
  schemaVersion: 1,
  question: "Does ExampleApp Community 2.4.0 on Linux support CSV export?",
  scope: { entity: "ExampleApp", release: "2.4.0", edition: "Community", platform: "Linux" },
  requirements: {
    csv: {
      question: "Does ExampleApp Community 2.4.0 on Linux support CSV export?",
      schema: { enum: ["supported", "refuted", "disputed"] },
      required: true,
    },
  },
  limits: { maxSearchAttempts: 3, deadlineMs: 30000 },
};
const WORKFLOWS = {
  extraction: {
    schemaVersion: 1,
    kind: "extraction",
    request: {
      manifestText: "Version: 2.4.0\nLicense: MIT\n",
      admission: {
        materialClass: "synthetic",
        claimedUrl: "https://example.org/scoutline-release-verification/manifest",
        title: "Synthetic release verification manifest",
      },
    },
  },
  comparison: {
    schemaVersion: 1,
    kind: "comparison",
    request: {
      schemaVersion: 1,
      question: "Compare CSV export support across one ExampleApp release.",
      entities: ["2.4.0"],
      dimensions: {
        csv: {
          question: "Does ExampleApp Community {entity} for Linux explicitly support CSV export?",
          criteria: ["Same edition, release and platform as the requested scope."],
        },
      },
      frame: { entity: "ExampleApp", edition: "Community", platform: "Linux" },
    },
  },
};

function syntheticAcquisitionFetch(target, init) {
  if (target === TAVILY_SEARCH) {
    return Response.json({
      results: [{ title: "Synthetic ExampleApp release fixture", url: FIXTURE_URL, content: FIXTURE_SOURCE }],
    });
  }
  if (target === TAVILY_EXTRACT) {
    let urls = [FIXTURE_URL];
    try {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (Array.isArray(body.urls) && body.urls.length > 0) urls = body.urls;
    } catch {
      // The real adapter owns request validation; this fallback only keeps the fixture total.
    }
    return Response.json({
      results: urls.map((url) => ({ url, title: "Synthetic ExampleApp release fixture", raw_content: FIXTURE_SOURCE })),
      failed_results: [],
    });
  }
  return undefined;
}

async function invokeNormalCommand({ profile, operation, env, judgeFetch }) {
  const root = await mkdtemp(path.join(tmpdir(), "scoutline-live-judge-check-"));
  const previousFetch = globalThis.fetch;
  const stdout = [];
  const stderr = [];
  const workflow = operation === "requirements" ? undefined : JSON.stringify(WORKFLOWS[operation]);
  const args = operation === "requirements"
    ? ["investigate", "--provider", "tavily", "--requirements-json", JSON.stringify(REQUIREMENTS), "--no-cache", "--isolated", "--json"]
    : ["investigate", "--provider", "tavily", "--workflow", "-", "--no-cache", "--isolated"];
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const synthetic = syntheticAcquisitionFetch(target, init);
    if (synthetic !== undefined) return synthetic;
    if (target === profile.endpoint) return judgeFetch(url, init);
    throw new Error("Release judge verification refused an unexpected network destination.");
  };
  try {
    const code = await main(args, {
      env: {
        HOME: root,
        TMPDIR: root,
        SCOUTLINE_CONFIG_DIR: path.join(root, "config"),
        SCOUTLINE_CACHE_DIR: path.join(root, "cache"),
        SCOUTLINE_ARTIFACTS_DIR: path.join(root, "artifacts"),
        SCOUTLINE_NO_FALLBACK: "1",
        SCOUTLINE_JUDGE: profile.route,
        SCOUTLINE_JUDGE_MODEL: profile.model,
        SCOUTLINE_JUDGE_TRANSMIT: "1",
        TAVILY_API_KEY: "synthetic-release-verification-key",
        [profile.credential]: env[profile.credential],
      },
      loadScoutlineConfig: async () => ({ version: 1, providers: {} }),
      configFanout: false,
      agentRegistrationCheck: async () => {},
      readRequirementsQuotaSnapshot: async () => undefined,
      invocation: {
        stdoutIsTTY: false,
        stdinIsTTY: false,
        environmentOutputMode: "data",
        readStdin: async () => {
          if (workflow === undefined) throw new Error("Requirements mode unexpectedly read stdin.");
          return workflow;
        },
        writeStdout: (value) => stdout.push(String(value)),
        writeStderr: (value) => stderr.push(String(value)),
        runQuietly: async (fn) => fn(),
        setExitCode: () => {},
      },
    });
    const text = stdout.join("");
    let parsed = null;
    if (text.trim() !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        return {
          code: 2,
          stdout: text,
          stderr: stderr.join(""),
          parsed: { error: { code: "INVALID_COMMAND_OUTPUT", message: "Normal command stdout was not JSON." } },
        };
      }
    }
    return { code, stdout: text, stderr: stderr.join(""), parsed };
  } finally {
    globalThis.fetch = previousFetch;
    await rm(root, { recursive: true, force: true });
  }
}

function selectedProfiles(values) {
  const selected = new Map();
  for (const value of values) {
    const separator = value.indexOf(":");
    const route = separator < 0 ? "" : value.slice(0, separator);
    const model = separator < 0 ? "" : value.slice(separator + 1);
    if (route !== "openrouter" && route !== "typesafe") {
      throw new Error(`Unsupported judge route "${route}". Use openrouter or typesafe.`);
    }
    const descriptor = judgeDescriptor(route, model);
    selected.set(`${route}:${model}`, {
      route,
      model: descriptor.requestedModel,
      endpoint: descriptor.endpoint,
      credential: judgeRouteEnvVar(route),
    });
  }
  return [...selected.values()];
}

function selectedOperations(values) {
  const selected = [];
  for (const operation of values) {
    if (!DEFAULT_OPERATIONS.includes(operation)) {
      throw new Error(`Unsupported operation "${operation}". Use requirements, extraction, or comparison.`);
    }
    if (!selected.includes(operation)) selected.push(operation);
  }
  return selected;
}

function judgmentRecords(operation, parsed) {
  const requirements = operation === "requirements"
    ? parsed?.requirements
    : operation === "extraction"
      ? parsed?.result?.requirements
      : parsed?.engine?.requirements;
  if (requirements === null || typeof requirements !== "object" || Array.isArray(requirements)) return [];
  return Object.values(requirements).flatMap((row) => {
    if (!Array.isArray(row?.attemptedRecords)) return [];
    return row.attemptedRecords.filter((record) => {
      const kind = record?.metadata?.kind;
      return (typeof kind === "string" && kind.includes("judgment")) ||
        (kind === undefined && Array.isArray(record?.assessments) && record.assessments.length > 0);
    });
  });
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function summarizeRow(operation, parsed, exitCode, wall) {
  const records = judgmentRecords(operation, parsed);
  const acceptedRecords = records.filter((record) => record.trusted === true).length;
  const unacceptedRecords = records.length - acceptedRecords;
  const acceptance = {
    status: records.length === 0
      ? "unavailable"
      : acceptedRecords === records.length
        ? "accepted"
        : acceptedRecords === 0
          ? "not-accepted"
          : "partial",
    acceptedRecords,
    unacceptedRecords,
    reasons: [...new Set(records
      .filter((record) => record.trusted !== true && typeof record.reason === "string")
      .map((record) => record.reason))],
  };

  const rawValues = operation === "extraction"
    ? records.flatMap((record) => (Array.isArray(record.assessments) ? record.assessments : []))
      .map((assessment) => assessment?.rawSupport)
      .filter(finiteNumber)
    : [];
  const rawSupport = {
    status: operation !== "extraction" ? "not-applicable" : rawValues.length > 0 ? "available" : "unavailable",
    values: rawValues,
  };

  const elapsed = records.map((record) => record?.metadata?.elapsedMs).filter(finiteNumber);
  const latencyMs = {
    wall,
    judgeStatus: elapsed.length === 0 ? "unavailable" : elapsed.length === records.length ? "available" : "partial",
    judge: elapsed.length === 0 ? null : elapsed.reduce((sum, value) => sum + value, 0),
  };

  const usages = records.map((record) => record?.metadata?.usage);
  const completeUsages = usages.filter((usage) => finiteNumber(usage?.inputTokens) && finiteNumber(usage?.outputTokens));
  const anyTokenUsage = usages.some((usage) =>
    ["inputTokens", "outputTokens", "reasoningTokens"].some((key) => finiteNumber(usage?.[key])),
  );
  const tokenValue = (key) => {
    const values = usages.map((usage) => usage?.[key]).filter(finiteNumber);
    return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0);
  };
  const tokenUsage = {
    status: !anyTokenUsage
      ? "unavailable"
      : completeUsages.length === records.length
        ? "available"
        : "partial",
    inputTokens: tokenValue("inputTokens"),
    outputTokens: tokenValue("outputTokens"),
    reasoningTokens: tokenValue("reasoningTokens"),
  };

  return {
    outcome: parsed?.error !== undefined ? "failed" : exitCode === 0 ? "complete" : exitCode === 1 ? "partial" : "failed",
    exitCode,
    acceptance,
    rawSupport,
    latencyMs,
    tokenUsage,
  };
}

function credentialValues(env) {
  return Object.entries(env)
    .filter(([name, value]) => /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(name) && typeof value === "string" && value !== "")
    .map(([, value]) => value);
}

function safeDiagnostic(value, secrets) {
  const text = value instanceof Error ? value.message : String(value ?? "Unknown command failure.");
  return redactSecrets(text, secrets);
}

export async function runMatrix(options, deps = {}) {
  if (options.run !== true) throw new Error("Explicit --run is required; no investigation was started.");
  if (options.consentTransmit !== true) {
    throw new Error("Explicit --consent-transmit is required; no investigation was started.");
  }
  if (options.ci === true) throw new Error("Live judge verification refuses to run in CI.");

  const profiles = selectedProfiles(options.profiles ?? DEFAULT_PROFILES);
  const operations = selectedOperations(options.operations ?? DEFAULT_OPERATIONS);
  if (profiles.length === 0 || operations.length === 0) {
    throw new Error("Select at least one profile and one operation.");
  }

  const env = deps.env ?? process.env;
  const secrets = credentialValues(env);
  const missing = [...new Set(profiles.map((profile) => profile.credential))]
    .filter((name) => typeof env[name] !== "string" || env[name].trim().length === 0);
  if (missing.length > 0) {
    throw new Error(`Missing selected-route credential environment variables: ${missing.join(", ")}.`);
  }

  const invoke = deps.invoke ?? invokeNormalCommand;
  const now = deps.now ?? Date.now;
  const rows = [];
  for (const profile of profiles) {
    for (const operation of operations) {
      const started = now();
      let result;
      let thrown;
      try {
        result = await invoke({
          profile,
          operation,
          env,
          judgeFetch: deps.judgeFetch ?? globalThis.fetch,
        });
      } catch (error) {
        thrown = error;
      }
      const wall = Math.max(0, now() - started);
      const base = {
        route: profile.route,
        model: profile.model,
        operation,
      };
      if (thrown !== undefined) {
        rows.push({
          ...base,
          ...summarizeRow(operation, null, null, wall),
          outcome: "failed",
          error: { code: "COMMAND_INVOCATION_FAILED", message: safeDiagnostic(thrown, secrets) },
        });
        continue;
      }
      const row = {
        ...base,
        ...summarizeRow(operation, result.parsed, result.code, wall),
      };
      if (result.parsed === null) {
        row.outcome = "failed";
        row.error = {
          code: "EMPTY_COMMAND_OUTPUT",
          message: safeDiagnostic(result.stderr || "Normal command returned no JSON output.", secrets),
        };
      } else if (result.parsed.error !== undefined) {
        row.error = {
          code: safeDiagnostic(result.parsed.error.code ?? "COMMAND_FAILED", secrets),
          message: safeDiagnostic(result.parsed.error.message ?? result.parsed.error, secrets),
        };
      }
      rows.push(row);
    }
  }
  return { schemaVersion: 1, rows, failed: rows.some((row) => row.outcome === "failed") };
}

const USAGE = `Usage: node scripts/live-judge-check.mjs --run --consent-transmit [options]

Operator-only live judge verification. Requires a non-CI environment and the
selected routes' OPENROUTER_API_KEY and/or TYPESAFE_API_KEY credentials.
Synthetic acquisition fixtures are local; judge requests are transmitted.

Options:
  --run                         Explicit execution opt-in (required)
  --consent-transmit            Consent to transmit synthetic fixture judgments (required)
  --profile <route:model>       Repeatable authoritative profile selector
  --operation <name>            Repeatable: requirements, extraction, comparison
  --help, -h                    Print this help without invoking the matrix

Defaults: OpenRouter typesafe/jev-1.14 and liquid/d1.2, direct TypeSafe
jev-1.14.0; all three operations. Writes matrix JSON to stdout. Exit 0 means
the matrix completed (including honest partial/indeterminate rows), exit 1
means at least one row failed, and exit 2 means usage/preflight failure.
`;

function parseCli(argv) {
  const options = { run: false, consentTransmit: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const separator = argument.indexOf("=");
    const flag = separator < 0 ? argument : argument.slice(0, separator);
    if (argument === "--run") options.run = true;
    else if (argument === "--consent-transmit") options.consentTransmit = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else if (flag === "--profile" || flag === "--operation") {
      const inline = separator >= 0;
      const value = inline ? argument.slice(separator + 1) : argv[index + 1];
      if (value === undefined || value === "" || (!inline && value.startsWith("--"))) {
        throw new Error(`${flag} requires a value.`);
      }
      const key = flag === "--profile" ? "profiles" : "operations";
      options[key] ??= [];
      options[key].push(value);
      if (!inline) index += 1;
    } else {
      throw new Error("Unknown argument. Use --help for the supported interface.");
    }
  }
  return options;
}

export async function runCli(argv, deps = {}) {
  const env = deps.env ?? process.env;
  try {
    const parsed = parseCli(argv);
    if (parsed.help) return { code: 0, stdout: USAGE, stderr: "" };
    const { help: _help, ...selection } = parsed;
    const ci = typeof env.CI === "string" && env.CI !== "" && env.CI !== "0" && env.CI.toLowerCase() !== "false";
    const report = await (deps.runMatrix ?? runMatrix)({ ...selection, ci }, deps);
    return {
      code: report.failed ? 1 : 0,
      stdout: `${JSON.stringify(report, null, 2)}\n`,
      stderr: "",
    };
  } catch (error) {
    return {
      code: 2,
      stdout: "",
      stderr: `${safeDiagnostic(error, credentialValues(env))}\nUse --help for the supported interface.\n`,
    };
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await runCli(process.argv.slice(2));
  if (result.stdout !== "") process.stdout.write(result.stdout);
  if (result.stderr !== "") process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
