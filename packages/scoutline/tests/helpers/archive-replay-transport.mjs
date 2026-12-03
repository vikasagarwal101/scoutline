// Keep real Fetch redirect handling while routing the compiled CLI to loopback.
const nativeFetch = globalThis.fetch;
const fixture = process.env.SCOUTLINE_TEST_REPLAY_ORIGIN;

globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (!["https://web.archive.org", "https://archive.org", "https://example.com"].includes(url.origin)) {
    throw new Error(`Unexpected fixture request: ${url.href}`);
  }
  const response = await nativeFetch(fixture + url.pathname + url.search, options);
  // Restore the logical origin, retaining the final path chosen by Fetch.
  Object.defineProperty(response, "url", { value: response.url.replace(fixture, url.origin) });
  return response;
};
