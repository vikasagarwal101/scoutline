/**
 * Bounded in-memory response consumption (Incremental Stream Bounding).
 *
 * Lives in `src/lib/` because it is shared by direct commands (`fetch`,
 * `archive`) and by provider clients under `src/providers/`, which sit behind
 * the provider boundary and cannot import from `src/commands/`.
 */

import { ValidationError } from "./errors.js";

/**
 * Shared in-memory response ceiling for direct commands and provider clients.
 * Responses declaring or streaming beyond this ceiling reject immediately.
 */
export const MAX_BUFFERED_RESPONSE_BYTES = 50 * 1024 * 1024;

function createAbortError(): Error {
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Incrementally read from a ReadableStream up to maxBytes.
 * Throws ValidationError if incoming data exceeds maxBytes without buffering the remainder.
 * When `signal` is provided, aborts cancel the reader once, reject promptly with AbortError,
 * and release the reader lock in `finally`.
 */
export async function readBoundedResponseBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  label = "Response size",
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!body) {
    return Buffer.alloc(0);
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  let cancelPromise: Promise<void> | undefined;
  const cancelOnce = (reason?: unknown): Promise<void> => {
    if (!cancelPromise) {
      cancelPromise = reader.cancel(reason).catch(() => {});
    }
    return cancelPromise;
  };

  let aborting = false;
  let onAbort: (() => void) | undefined;
  let abortPromise: Promise<never> | undefined;

  if (signal !== undefined) {
    if (signal.aborted) {
      try {
        await cancelOnce(signal.reason);
        throw createAbortError();
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore if stream already released/errored
        }
      }
    }
    abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        aborting = true;
        void cancelOnce(signal.reason);
        reject(createAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    // Prevent unhandledRejection if abort fires after the race settles.
    abortPromise.catch(() => {});
  }

  try {
    while (true) {
      if (signal?.aborted) {
        aborting = true;
        await cancelOnce(signal.reason);
        throw createAbortError();
      }
      let result: Awaited<ReturnType<typeof reader.read>>;
      if (abortPromise !== undefined) {
        const readPromise = reader.read();
        // Attach handler immediately so a late stream rejection after abort never goes unhandled.
        readPromise.catch(() => {});
        result = await Promise.race([readPromise, abortPromise]);
      } else {
        result = await reader.read();
      }
      if (signal?.aborted) {
        aborting = true;
        await cancelOnce(signal.reason);
        throw createAbortError();
      }
      const { done, value } = result;
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await cancelOnce();
          throw new ValidationError(
            `${label} (${totalBytes} bytes) exceeds in-memory ceiling (${Math.round(maxBytes / (1024 * 1024))}MB).`,
            "Use --out <file> to stream large responses directly to disk.",
          );
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    }
    return Buffer.concat(chunks);
  } catch (err) {
    if (signal?.aborted) {
      aborting = true;
    }
    await cancelOnce(signal?.reason);
    throw err;
  } finally {
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
    if (aborting) {
      await cancelOnce(signal?.reason);
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore if stream already released/errored
    }
  }
}
