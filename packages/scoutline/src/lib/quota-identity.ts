import { createHash } from "node:crypto";
import { resolveZaiApiKey } from "../providers/zai/credentials.js";
import { resolveTavilyApiKey } from "../providers/tavily/credentials.js";
import { resolveBraveApiKey } from "../providers/brave/credentials.js";
import { resolveFirecrawlApiKey } from "../providers/firecrawl/credentials.js";
import { resolveJinaApiKey } from "../providers/jina/credentials.js";
import { getLinkupApiKey } from "../providers/linkup/credentials.js";
import { getSearchApiKey } from "../providers/searchapi/credentials.js";
import { getSpiderApiKey } from "../providers/spider/credentials.js";

/** Match only providers whose quota credential resolution is known. */
export function quotaCredentialFingerprint(
  descriptor: { readonly id: string },
  env: NodeJS.ProcessEnv,
): string | undefined {
  let key: string | undefined;
  switch (descriptor.id) {
    case "zai": key = resolveZaiApiKey(env); break;
    case "tavily": key = resolveTavilyApiKey(env); break;
    case "brave": key = resolveBraveApiKey(env); break;
    case "firecrawl": key = resolveFirecrawlApiKey(env); break;
    case "jina": key = resolveJinaApiKey(env); break;
    case "linkup": key = getLinkupApiKey(env); break;
    case "searchapi": key = getSearchApiKey(env); break;
    case "spider": key = getSpiderApiKey(env); break;
    case "minimax": {
      const raw = env.MINIMAX_API_KEY;
      key = typeof raw === "string" && raw.trim() ? raw : undefined;
      break;
    }
  }
  return key === undefined ? undefined : createHash("sha256").update(key).digest("hex");
}
