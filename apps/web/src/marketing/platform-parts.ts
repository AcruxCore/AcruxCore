import { FEATURE_LIST, type Feature } from './features';

/** Route of the platform overview page. */
export const PLATFORM_PATH = '/platform';

/** `<title>` of the platform overview page. */
export const PLATFORM_TITLE = 'LLMOps Platform Overview — AcruxCore';

/**
 * The seven parts of the LLMOps platform, in the order the site lists them.
 *
 * `FEATURE_LIST` also holds the Agents pillar, because it has a `/features`
 * page like the others. The site presents the agent as a second product that
 * runs on the platform, so the home page and the platform overview count seven
 * parts and show the agent beside them.
 */
export const PLATFORM_PARTS: Feature[] = FEATURE_LIST.filter((feature) => feature.slug !== 'agents');
