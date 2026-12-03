import { Agent, Pool } from "undici";

// Native Fetch uses this dispatcher for every hop, including redirects.

const nativeFetch = globalThis.fetch;
const fixture = process.env.SCOUTLINE_TEST_REPLAY_ORIGIN;
const dispatcher = new Agent({
  factory(origin, options) {
    if (String(origin) !== fixture) {
      throw new Error(`Unexpected fixture connection: ${origin}`);
    }
    return new Pool(origin, options);
  },
});

globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (!["https://web.archive.org", "https://archive.org", "https://example.com"].includes(url.origin)) {
    throw new Error(`Unexpected fixture request: ${url.href}`);
  }
  const response = await nativeFetch(fixture + url.pathname + url.search, { ...options, dispatcher });
  // Restore the logical origin, retaining the final path chosen by Fetch.
  Object.defineProperty(response, "url", { value: response.url.replace(fixture, url.origin) });
  return response;
};
