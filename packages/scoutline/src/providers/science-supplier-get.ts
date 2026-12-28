import {
  MAX_BUFFERED_RESPONSE_BYTES,
  readBoundedResponseBody,
} from "../lib/bounded-body.js";
import {
  ApiError,
  AuthError,
  NetworkError,
  QuotaError,
  TimeoutError,
  ValidationError,
} from "../lib/errors.js";
import { parseRetryAfterHintMs } from "../lib/retry-after.js";
import type { ProviderQuotaFetch } from "./types.js";

interface ScienceGetRequest {
  supplier: string;
  url: URL;
  userAgent: string;
  format: "text" | "json";
  timeoutMs: number;
  signal?: AbortSignal;
  mapStatusError: (status: number, timeoutMs: number, hintMs?: number) => Error;
  fetch: ProviderQuotaFetch;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
}

// The public fetch injection type predates streamed reads. Some injected
// responses only supply one body method, unlike a real Response.
interface ScienceGetResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers?: { get?(name: string): string | null };
  readonly body?: ReadableStream<Uint8Array> | null;
  text?(): Promise<string>;
  json?(): Promise<unknown>;
}

function callerAbort(supplier: string): ApiError {
  return new ApiError(
    `${supplier} request was aborted by the caller (Ctrl-C or external signal)`,
    499,
  );
}

function isTypedTransportError(
  error: unknown,
): error is AuthError | ApiError | QuotaError | TimeoutError | ValidationError {
  return (
    error instanceof AuthError ||
    error instanceof ApiError ||
    error instanceof QuotaError ||
    error instanceof TimeoutError ||
    error instanceof ValidationError
  );
}

function normalizeTransportError(
  error: unknown,
  supplier: string,
  timeoutMs: number,
  timedOut: boolean,
  signal?: AbortSignal,
): Error {
  if (isTypedTransportError(error)) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return signal?.aborted || !timedOut
      ? callerAbort(supplier)
      : new TimeoutError(timeoutMs);
  }
  return new NetworkError(`${supplier} network error`);
}

function parseJson(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/** One GET for a Science Supplier, with the deadline armed through body consumption. */
export function boundedScienceGet(request: ScienceGetRequest & { format: "text" }): Promise<string>;
export function boundedScienceGet(request: ScienceGetRequest): Promise<unknown>;
export async function boundedScienceGet({
  supplier, url, userAgent, format, timeoutMs, signal, mapStatusError,
  fetch, setTimeout: setT, clearTimeout: clearT,
}: ScienceGetRequest): Promise<unknown> {
  if (signal?.aborted) throw callerAbort(supplier);

  let timedOut = false;
  const controller = new AbortController();
  const timeoutId = setT(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abortWithExternal = () => controller.abort();
  if (signal !== undefined) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", abortWithExternal, { once: true });
    }
  }
  try {
    const res: ScienceGetResponse = await fetch(url, {
      method: "GET",
      headers: { "User-Agent": userAgent },
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw mapStatusError(res.status, timeoutMs, parseRetryAfterHintMs(res.headers));
    }
    // Reject oversized declarations early and still count the bytes in
    // every stream that proceeds to the read.
    const contentLengthHeader = res.headers?.get?.("content-length");
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_BUFFERED_RESPONSE_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new ApiError(
        `${supplier} response exceeds the 50MB in-memory ceiling (${contentLengthHeader} bytes declared) — refusing to buffer`,
        413,
      );
    }
    try {
      if (res.body) {
        let buf;
        try {
          buf = await readBoundedResponseBody(
            res.body, MAX_BUFFERED_RESPONSE_BYTES, `${supplier} response`,
          );
        } catch (err) {
          if (err instanceof ValidationError) {
            throw new ApiError(
              `${supplier} response exceeds the 50MB in-memory ceiling (stream exceeded it mid-read) — refusing to buffer`,
              413,
            );
          }
          throw err;
        }
        const text = buf.toString("utf8");
        return format === "text" ? text : parseJson(text);
      }
      if (format === "text") {
        return typeof res.text === "function" ? await res.text() : "";
      }
      if (typeof res.text === "function") return parseJson(await res.text());
      if (typeof res.json === "function") return await res.json();
      return {};
    } catch (err) {
      // An interrupted body read can reject with undici's "terminated"
      // TypeError. The controller identifies the cause, and the caller
      // wins a deadline tie.
      if (controller.signal.aborted && signal?.aborted) throw callerAbort(supplier);
      if (controller.signal.aborted && !timedOut) throw callerAbort(supplier);
      if (controller.signal.aborted) {
        throw isTypedTransportError(err) ? err : new TimeoutError(timeoutMs);
      }
      if (err instanceof ApiError || err instanceof ValidationError) throw err;
      if (err instanceof SyntaxError) {
        throw new ApiError(`${supplier} returned a malformed response`, 500, {
          retryable: false,
        });
      }
      throw new ApiError(`${supplier} returned a malformed response`, 500);
    }
  } catch (err) {
    throw normalizeTransportError(err, supplier, timeoutMs, timedOut, signal);
  } finally {
    if (signal !== undefined) {
      signal.removeEventListener("abort", abortWithExternal);
    }
    clearT(timeoutId);
    controller.abort();
  }
}
