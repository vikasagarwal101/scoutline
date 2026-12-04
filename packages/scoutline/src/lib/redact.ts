/**
 * Recursive Provider credential redaction (DESIGN.md §16).
 *
 * This Module is the single source of truth for stripping Provider
 * credentials before any value leaves Scoutline's outward boundaries:
 * formatted errors, cached metadata, quota failures, diagnostics output,
 * and fatal shell errors.
 *
 * Redaction properties (Phase 4 P4-01):
 *   - Case-insensitive for the canonical credential-shaped keys.
 *   - Recursive through nested arrays and plain objects.
 *   - Non-mutating — the original input is never modified.
 *   - Secret-aware — every configured secret value is replaced inside
 *     any string the value tree reaches, not just the configured key.
 *   - Empty-safe — empty strings are never treated as a replacement token.
 *
 * The Module retains the legacy `redactSecrets(value, apiKey?)` and
 * `redactTool(tool)` exports so existing call sites keep compiling.
 * New code should pass an explicit array of secrets so every Provider's
 * credential is covered in one pass.
 */

import type { Tool } from "./mcp-tool.js";

/**
 * Canonical credential-shaped key names. Lowercased so case-insensitive
 * matching is a one-step compare. Covers every name DESIGN.md §16
 * enumerates plus the common HTTP header aliases.
 */
const CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  "authorization",
  "x-api-key",
  "api_key",
  "apikey",
  "access_token",
  "token",
  "z_ai_api_key",
  "zai_api_key",
  "minimax_api_key",
  "tavily_api_key",
  "exa_api_key",
  "brave_search_api_key",
  "firecrawl_api_key",
  "parallel_api_key",
  "perplexity_api_key",
  "jina_api_key",
  "bocha_api_key",
  // #232: the v3 provider env names their credentials modules read —
  // the key-set surface had missed all four (only the [=:] rows and the
  // env scan carried them).
  "linkup_api_key",
  "spider_api_key",
  "ydc_api_key",
  "you_api_key",
  "searchapi_api_key",
  "serpapi_api_key",
  "kagi_api_key",
  "kagi_token",
  "deepseek_api_key",
  "ncbi_api_key",
  "openalex_api_key",
  // Judge routes (dual-route Jev): both route credentials are real
  // credentials and stay redacted even when their route is inactive.
  "openrouter_api_key",
  "typesafe_api_key",
]);

const REDACTED = "[REDACTED]";

/**
 * Replace credential-shaped substrings inside a single string. Useful
 * for error messages and load-failure texts where the value is a flat
 * string rather than a structured object.
 *
 * Replaces:
 *   - Authorization header values under common schemes: `Bearer`,
 *     `Basic`, `Digest`, `Token`, and `ApiKey` (any case).
 *   - `Credential=` parameter values, covering the AWS SigV4 header form
 *     (`AWS4-HMAC-SHA256 Credential=AKIA…/scope`) that carries no scheme
 *     keyword of its own (#180). The label is preserved; the value is not.
 *   - x-api-key assignments (any case; `=`, `:`, or whitespace as the
 *     key/value separator — covers both `x-api-key=value` and
 *     `x-api-key value`).
 *   - Z_AI_API_KEY, ZAI_API_KEY, MINIMAX_API_KEY, TAVILY_API_KEY,
 *     EXA_API_KEY, BRAVE_SEARCH_API_KEY, FIRECRAWL_API_KEY,
 *     YDC_API_KEY, YOU_API_KEY, LINKUP_API_KEY, SPIDER_API_KEY,
 *     BOCHA_API_KEY, SEARCHAPI_API_KEY, SERPAPI_API_KEY,
 *     KAGI_API_KEY, KAGI_TOKEN assignments.
 *   - The literal credentials passed in `extraSecrets` (each value is
 *     replaced wherever it appears; empty strings are skipped).
 *
 * @param input - The string from which credential-like values are redacted
 * @param extraSecrets - Optional secret(s) additionally replaced wherever
 *   their values appear
 * @returns The input with every detected credential replaced by
 *   `[REDACTED]`
 */
export function redactCredentialString(input: string, extraSecrets?: string | string[]): string {
  if (typeof input !== "string") return input;
  let result = input;
  // 1.6: broaden to non-Bearer schemes. Scheme-specialized to balance
  // false-positive risk against credential-coverage:
  //   - Bearer/Token/ApiKey: min 8-char token avoids prose false positives
  //     like "Token Plan" (a domain term in this codebase).
  //   - Basic: base64 credentials can be short, so no length floor.
  //   - Digest: comma-separated key=value params — the full param list
  //     is consumed so sensitive fields (response, nonce) don't leak.
  // Two-pass approach for Bearer / Token / ApiKey so prose like
  // "Token subscription and Basic understanding are ordinary prose"
  // is preserved while real credentials (mid-string, in error messages)
  // are still redacted:
  //   1. In an `Authorization:` header context the existing 8-char floor
  //      is trusted — `Authorization: Token abcdefgh` must redact. The
  //      prefix is captured and preserved; only the scheme + value is
  //      replaced with REDACTED.
  //   2. Outside that context, ALSO require at least one credential-like
  //      character (digit, hyphen, underscore, uppercase letter). Pure
  //      lowercase 8+ char runs like "subscription" / "understanding" are
  //      too common in English prose to redact blindly. The credential
  //      check runs in a separate case-SENSITIVE regex tested in a replace
  //      callback — `(?-i:...)` inline modifier groups are V8 7.3+ (Node
  //      24 accepts, Node 22 runtimes reject at compile time; engines
  //      promises >=22).
  const CREDENTIAL_CHAR = /[^a-z\s]/; // case-sensitive by design (no /i) — any non-lowercase-letter char: uppercase, digit, punctuation
  // Value capture terminates at `"` and whitespace so JSON string/property
  // boundaries are never crossed. Comma-bearing credentials (CSV key lists,
  // Bearer abcdefghij,IJKLMNOP) are captured and redacted whole. In the bare
  // pass, trailing punctuation is stripped before the CREDENTIAL_CHAR check
  // so prose like "Token subscription," or "token context..." survives.
  result = result.replace(
    /(Authorization\s*:\s*)(?:Bearer|Token|ApiKey)\s+[^\s"]{8,}/gi,
    (_match, prefix: string) => prefix + REDACTED,
  );
  // The lookbehind keeps a bare scheme match from starting mid-identifier
  // (KAGI_TOKEN abc123 must not become KAGI_[REDACTED]); an env-var-name
  // form is handled by the key-specific rows below.
  result = result.replace(/(?<![A-Za-z0-9_])(?:Bearer|Token|ApiKey)\s+([^\s"]{8,})/gi, (match, value: string) => {
    // ponytail: quote cut defensive since regex excludes ", upgrade to AST parser if complex grammar needed
    const quoteIdx = value.indexOf('"');
    const candidate = (quoteIdx === -1 ? value : value.slice(0, quoteIdx)).replace(
      /[",.;:)\]]+$/,
      "",
    );
    return CREDENTIAL_CHAR.test(candidate) ? REDACTED : match;
  });
  // Quoted-scheme recovery pass (#171 review F3): recover coverage for
  // quoted credentials (e.g. Bearer "ghp_..." or JSON Bearer \"ghp_...\")
  // that bare [^\s"]{8,} cannot match. Exclude backslash, quotes, and
  // whitespace from capture so JSON escape backslashes are swallowed into
  // the match without leaving orphan backslashes, while CREDENTIAL_CHAR
  // protects quoted prose.
  // ponytail: M4b escape-spanning omitted — RFC 6750 token68 and standard
  // credentials never embed escaped quotes mid-token; upgrade if exotic token grammar arises.
  result = result.replace(
    /(?<![A-Za-z0-9_])(?:Bearer|Token|ApiKey)\s+\\?"([^"\\\s]{8,})\\?"/gi,
    (match, value: string) => {
      const candidate = value.replace(/[",.;:)\]]+$/, "");
      return CREDENTIAL_CHAR.test(candidate) ? REDACTED : match;
    },
  );
  // Same two-pass approach for Basic. The Authorization-context pass
  // covers `Authorization: Basic …` regardless of value composition; the
  // outside-context pass requires a credential-like character (same
  // case-sensitive CREDENTIAL_CHAR check) to keep prose like
  // `Basic understanding` untouched. Both terminate at `"` so JSON
  // property boundaries are preserved.
  result = result.replace(
    /(Authorization\s*:\s*)Basic\s+[^\s"]+/gi,
    (_match, prefix: string) => prefix + REDACTED,
  );
  result = result.replace(/Basic\s+([^\s"]{8,})/gi, (match, value: string) => {
    const candidate = value.replace(/[",.;:)\]]+$/, "");
    return CREDENTIAL_CHAR.test(candidate) ? REDACTED : match;
  });
  // Honor RFC 7235 quoted-string values in Digest parameters. The value
  // span may be either a bare token `[^\s,"]+` or a quoted string
  // `\\?"(?:[^"\\]|\\.)*?\\?"` (supporting JSON-escaped quotes without
  // swallowing closing delimiters), and the comma-separated param list
  // must consume every parameter (including `nonce=` and `response=`) so
  // they don't leak when a quoted realm contains an internal space, e.g.
  // `realm="My App"`. Bare alternative excludes `"` to prevent swallowing
  // JSON structural string boundaries.
  result = result.replace(
    /Digest\s+(?:[^\s,=]+=(?:\\?"(?:[^"\\]|\\.)*?\\?"|[^\s,"]+)|[^\s,"]+)(?:,\s*(?:[^\s,=]+=(?:\\?"(?:[^"\\]|\\.)*?\\?"|[^\s,"]+)|[^\s,"]+))*/gi,
    REDACTED,
  );
  // #180 gap 1: AWS SigV4 (and any other scheme that carries its credential
  // in a `Credential=` parameter) was uncovered by the Bearer/Token/ApiKey/
  // Basic/Digest family, so the access-key-id in
  // `Authorization: AWS4-HMAC-SHA256 Credential=AKIA…/20260916/…,
  // SignedHeaders=…, Signature=…` survived redaction. Value capture
  // terminates at whitespace, comma, or quote — the Digest param
  // discipline — so the comma-separated sibling params stay readable.
  // The `Credential=` label is preserved like the `Authorization: ` prefix
  // above; only the value is replaced. No context gate: a bare `Credential=`
  // in prose is rare and redaction errs toward redacting. Terminators are
  // whitespace, comma, quote, ampersand, and semicolon — the header form's
  // comma-separated siblings AND the presigned-URL query form's `&`-separated
  // params (X-Amz-Credential=…&X-Amz-Signature=…) both keep their sibling
  // labels readable (PR #185 review).
  result = result.replace(/(Credential=)[^\s,"&;]+/gi, `$1${REDACTED}`);
  // Tavily API keys carry the `tvly-` prefix; redact the full token
  // wherever it appears (logs, URLs, error bodies).
  result = result.replace(/tvly-[A-Za-z0-9_-]+/gi, REDACTED);
  // Firecrawl API keys carry the `fc-` prefix. The `{20,}` length
  // constraint avoids false positives on short prose tokens like "fc-ab"
  // while still matching real Firecrawl keys (which are 32+ chars).
  result = result.replace(/fc-[a-zA-Z0-9]{20,}/gi, REDACTED);
  // Fixup C — W3: the class accepts either `=`, `:`, or any whitespace
  // as the key/value separator. The trailing `\S+` consumes the secret
  // value; the entire `key + separator + value` span is replaced with
  // the redaction marker.
  result = result.replace(/(?<![A-Za-z0-9_])x-api-key[\s=:]+[^\s,;"'`]+/gi, REDACTED);
  // F5 (code-review-baseline): add `:` as a separator so the JSON/YAML/
  // HTTP-header form `Z_AI_API_KEY: sk-foo` is redacted, not just the
  // `=` shell form. Bare whitespace is intentionally NOT a separator
  // here (unlike x-api-key): these env-var names appear frequently in
  // prose error messages ("MINIMAX_API_KEY environment variable is
  // required") and a whitespace separator would over-redact that prose.
  // The `\s*[=:]\s*` class is a strict superset of the prior `\s*=\s*`.
  // Value span `[^\s"]+` terminates at `"` to preserve JSON string boundaries.
  result = result.replace(/(?<![A-Za-z0-9_])Z_AI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])ZAI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])MINIMAX_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])TAVILY_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])EXA_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])BRAVE_SEARCH_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])FIRECRAWL_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])PARALLEL_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])PERPLEXITY_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])JINA_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  // v3 providers (#78): incumbent [=:] shape plus the x-api-key
  // whitespace-separator convention, guarded by the #44 true-credential
  // bar (8+ chars containing both a letter and a digit) so ordinary
  // prose naming the variable ("LINKUP_API_KEY is not set") stays intact.
  // Value span `[^\s"]{8,}` terminates at `"` to preserve JSON string boundaries (#174).
  result = result.replace(/(?<![A-Za-z0-9_])YDC_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])YOU_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])LINKUP_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])SPIDER_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])BOCHA_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])SEARCHAPI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])SERPAPI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  // Kagi (#215): canonical KAGI_API_KEY plus the legacy KAGI_TOKEN
  // alias accepted by providers/kagi/credentials.ts.
  result = result.replace(/(?<![A-Za-z0-9_])KAGI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])KAGI_TOKEN\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])DEEPSEEK_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  // Science credential env vars (#208): PubMed (NCBI_API_KEY) and
  // OpenAlex (OPENALEX_API_KEY) rate-tier keys are optional but real
  // credentials — same [=:] assignment shape as the Provider keys.
  result = result.replace(/(?<![A-Za-z0-9_])NCBI_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])OPENALEX_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  // Judge route credentials (dual-route Jev): both route env names are
  // real credentials. The `[=:]` separator shape matches every other
  // Provider row, so `OPENROUTER_API_KEY: sk-…` and
  // `TYPESAFE_API_KEY=…` redact while prose that merely NAMES the
  // variable ("TYPESAFE_API_KEY is not set") stays readable.
  result = result.replace(/(?<![A-Za-z0-9_])OPENROUTER_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  result = result.replace(/(?<![A-Za-z0-9_])TYPESAFE_API_KEY\s*[=:]\s*[^\s"]+/gi, REDACTED);
  // #180 gap 2: the lookaheads are scoped to the value token (`[^\s"]*`)
  // rather than to a bare non-space run. `\S` includes the JSON quote, so
  // `{"h":"YDC_API_KEY abcdefgh","n":1}` saw the sibling `1` across the
  // closing quote and redacted a value carrying no digit of its own. The
  // capture below already terminated at `"` (#174); only the lookaheads
  // still crossed it.
  // #185 review: one guarded pattern, every provider credential env
  // name — kept as a loop so the lookahead/capture boundary can never
  // drift between rows again. #232 widened the list from nine rows to
  // cover the incumbent providers alongside the v3/searchapi/kagi rows.
  for (const key of [
    "YDC_API_KEY",
    "YOU_API_KEY",
    "LINKUP_API_KEY",
    "SPIDER_API_KEY",
    "BOCHA_API_KEY",
    "SEARCHAPI_API_KEY",
    "SERPAPI_API_KEY",
    "KAGI_API_KEY",
    "KAGI_TOKEN",
    "DEEPSEEK_API_KEY",
    "Z_AI_API_KEY",
    "ZAI_API_KEY",
    "TAVILY_API_KEY",
    "EXA_API_KEY",
    "BRAVE_SEARCH_API_KEY",
    "FIRECRAWL_API_KEY",
    "PARALLEL_API_KEY",
    "PERPLEXITY_API_KEY",
    "JINA_API_KEY",
    // Judge route credentials — same guarded shape as every other row:
    // a space-separated value only redacts when it is long enough and
    // carries both a letter and a digit, so naming the variable in prose
    // ("TYPESAFE_API_KEY and SCOUTLINE_JUDGE_TRANSMIT=1") stays intact.
    "OPENROUTER_API_KEY",
    "TYPESAFE_API_KEY",
  ]) {
    result = result.replace(
      new RegExp(`(?<![A-Za-z0-9_])${key}\\s+(?=[^\\s"]*\\d)(?=[^\\s"]*[A-Za-z])[^\\s"]{8,}`, "gi"),
      REDACTED,
    );
  }
  // Embedded credential substrings inside URLs, e.g.
  // `https://user:secret@host/path`. Catches both `https://` and
  // `http://` schemes and replaces the entire URL with the marker so
  // the user info does not leak.
  result = result.replace(/https?:\/\/[^\s/:]+:[^\s@\/]+@[^\s/]+/gi, REDACTED);
  const secrets = normalizeSecrets(extraSecrets);
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    // Escape regex meta characters so a secret containing characters
    // like `.` or `+` does not accidentally broaden the replacement.
    const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(escaped, "g"), REDACTED);
  }
  return result;
}

/**
 * Normalise the `secrets` argument to a deduplicated array of
 * non-empty strings. Whitespace-only entries are dropped (#222). A `undefined` argument yields an empty list;
 * a single string yields `[string]`; an array yields the filtered
 * list.
 */
function normalizeSecrets(secrets?: string | string[]): string[] {
  if (secrets === undefined) return [];
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string") continue;
    if (item.length === 0) continue; // empty string is never a token
    // #222: drop-only — a whitespace-only value (e.g. a credential env
    // var set to "  ") must not become a whitespace replacement token
    // that mangles any matching gap in output. Never trim-to-match: a
    // secret with meaningful edge spaces matches only its exact literal.
    if (item.trim().length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * Resolve the configured Provider credential values from the current
 * process environment. Returned values are deduplicated and empty
 * entries skipped, so callers can pass the result directly to
 * {@link redactSecrets}.
 */
export function configuredSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: Array<string | undefined> = [
    env.Z_AI_API_KEY,
    env.ZAI_API_KEY,
    env.MINIMAX_API_KEY,
    env.TAVILY_API_KEY,
    env.EXA_API_KEY,
    env.BRAVE_SEARCH_API_KEY,
    env.FIRECRAWL_API_KEY,
    env.PARALLEL_API_KEY,
    env.PERPLEXITY_API_KEY,
    env.JINA_API_KEY,
    // v3 providers (#78): their literal credentials ride the same
    // literal-value pass — a secret embedded in query text or skeleton
    // URLs must not reach the always-on journal unredacted.
    env.LINKUP_API_KEY,
    env.SPIDER_API_KEY,
    env.BOCHA_API_KEY,
    env.YDC_API_KEY,
    env.YOU_API_KEY,
    env.SEARCHAPI_API_KEY,
    env.SERPAPI_API_KEY,
    env.KAGI_API_KEY,
    env.KAGI_TOKEN,
    env.DEEPSEEK_API_KEY,
    // #208: science supplier rate-tier credentials ride the same
    // literal-value pass as the Provider credentials.
    env.NCBI_API_KEY,
    env.OPENALEX_API_KEY,
    // Judge route credentials (dual-route Jev): BOTH routes are
    // recognized even when their route is inactive or their value is
    // overridden by a stored key — an inactive credential is still a
    // credential and must never reach an outward boundary in clear.
    env.OPENROUTER_API_KEY,
    env.TYPESAFE_API_KEY,
  ];
  return normalizeSecrets(candidates.filter((c): c is string => typeof c === "string"));
}

/**
 * Recursively redact credential values from an arbitrary tree.
 *
 * Accepts either a single string (back-compat overload) or an array of
 * secret values. Returns a NEW value tree; the input is never mutated.
 *
 * Key matching is case-insensitive over {@link CREDENTIAL_KEYS}. Plain
 * objects and arrays are descended into. Other object kinds (Date,
 * typed arrays, class instances) are returned as-is so their internal
 * state is not reflected.
 */
export function redactSecrets(value: unknown, secrets?: string | string[]): unknown {
  const normalized = normalizeSecrets(secrets);

  // Fast path: primitive value or null/undefined.
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string") {
    return redactCredentialString(value as string, normalized);
  }
  if (t !== "object") return value;

  // Recurse through arrays.
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, normalized));
  }

  // Skip exotic non-plain objects: Date, TypedArrays, Map, Set,
  // class instances. Plain objects descend; everything else is left
  // untouched to avoid reflecting internal state.
  if (!isPlainObject(value)) {
    return value;
  }

  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (CREDENTIAL_KEYS.has(key.toLowerCase())) {
      output[key] = REDACTED;
      continue;
    }
    output[key] = redactSecrets(input[key], normalized);
  }
  return output;
}

function isPlainObject(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Redact credential-shaped fields from a Tool's metadata tree.
 *
 * Back-compat: when called with a single argument the function reads
 * the configured Provider credentials from the current process
 * environment. When called with an explicit secrets argument, the
 * caller's value is used instead.
 */
export function redactTool(tool: Tool, secrets?: string | string[]): Tool {
  const resolved = secrets === undefined ? configuredSecrets() : normalizeSecrets(secrets);
  const clone = structuredClone(tool);
  return redactSecrets(clone, resolved) as Tool;
}
