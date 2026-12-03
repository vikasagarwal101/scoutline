import type { ProviderDescriptor } from '../providers/types.js';
import { ConfigurationError } from './errors.js';

export const FIRST_RUN_SETUP = 'No provider credentials configured for search. Run `scoutline init` (interactive), or export a provider key such as Z_AI_API_KEY, TAVILY_API_KEY, or EXA_API_KEY.';

/** Search readiness, not global readiness: some providers have keyless non-search capabilities. */
export function needsFirstRunSetup(env: NodeJS.ProcessEnv, descriptors: readonly ProviderDescriptor[], provider?: string): boolean {
  return provider === undefined && env.SCOUTLINE_PROVIDER === undefined && descriptors.length > 0 &&
    !descriptors.some((descriptor) => descriptor.isConfigured(env, 'search'));
}

export function requireSearchSetup(env: NodeJS.ProcessEnv, descriptors: readonly ProviderDescriptor[], provider?: string): void {
  if (needsFirstRunSetup(env, descriptors, provider)) throw new ConfigurationError(FIRST_RUN_SETUP);
}
