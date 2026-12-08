import type { ReactNode } from 'react';
import { AGENT_TAB_SLIDES } from './agent-tab-slider';
import { FEATURES } from './features';
import { KNOWLEDGE_SHOT } from './home-shots';
import { Ic } from './marketing-chrome';
import { PLATFORM_PARTS } from './platform-parts';
import { WEBSITE_ASSISTANT_PATH, WEBSITE_SHOTS, type ProductShot } from './website-assistant';

/** One tab of the parts showcase: a name, a screenshot, one sentence and a page to read more. */
export interface ShowcasePart {
  /** Unique within the list; used in the tab's id. */
  id: string;
  name: string;
  icon: ReactNode;
  summary: string;
  shot: ProductShot;
  /** Site path of the page about this part. */
  to: string;
  /** The link's text. */
  linkLabel: string;
}

/**
 * "More about prompts": the part's name with its first letter in lower case, except in
 * an acronym, so "MCP server" stays as it is.
 */
function moreAbout(name: string): string {
  return `More about ${name.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase())}`;
}

/** The Embed on website tab of an agent, from the agents page slider. */
const EMBED_SHOT = AGENT_TAB_SLIDES.find((s) => s.id === 'embed')!.shot;


/**
 * The parts the home page shows, the agent side first: agents, their knowledge,
 * the website chat and live chat, then the seven parts of the LLMOps platform.
 * The home page presents AcruxCore as one platform for both, so it lists them
 * together; `/platform` keeps to the seven.
 */
export const HOME_PARTS: ShowcasePart[] = [
  {
    id: 'agents',
    name: 'Agents',
    icon: FEATURES.agents.icon,
    summary:
      'An agent is a prompt, a model, your knowledge bases and HTTP tools. AcruxCore runs it on the server, so your app or your website sends one message and gets the answer back.',
    shot: FEATURES.agents.shot,
    to: '/features/agents',
    linkLabel: moreAbout('Agents'),
  },
  {
    id: 'knowledge',
    name: 'Knowledge bases',
    icon: (
      <Ic>
        <path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Z" />
        <path d="M5 17a3 3 0 0 1 3-3h11" />
      </Ic>
    ),
    summary:
      'Upload documents, spreadsheets or your website’s pages once. An agent searches documents and pages by meaning, and queries spreadsheets with SQL.',
    shot: KNOWLEDGE_SHOT,
    to: '/features/agents',
    linkLabel: moreAbout('Knowledge bases'),
  },
  {
    id: 'website-chat',
    name: 'Website chat',
    icon: (
      <Ic>
        <path d="M4 5h16v11H9l-5 4V5Z" />
        <path d="M8 9.5h8" />
        <path d="M8 12.5h5" />
      </Ic>
    ),
    summary:
      'One script tag puts an agent on your site as a chat. Give the setup your website’s address and it builds the agent from your pages, with no code.',
    shot: EMBED_SHOT,
    to: WEBSITE_ASSISTANT_PATH,
    linkLabel: 'More about the website assistant',
  },
  {
    id: 'live-chat',
    name: 'Live chat and leads',
    icon: (
      <Ic>
        <circle cx={9} cy={8} r={3.2} />
        <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
        <path d="M15.5 5.5h5v4h-2.5l-2.5 2v-6Z" />
      </Ic>
    ),
    summary:
      'When a visitor asks for a person, a teammate who is Available takes the chat from the dashboard. With nobody free, the agent saves the visitor’s email as a lead.',
    shot: WEBSITE_SHOTS.liveThread,
    to: `${WEBSITE_ASSISTANT_PATH}#live-chat`,
    linkLabel: 'More about live chat',
  },
  ...PLATFORM_PARTS.map(
    (p): ShowcasePart => ({
      id: p.slug,
      name: p.name,
      icon: p.icon,
      summary: p.summary,
      shot: p.shot,
      to: `/features/${p.slug}`,
      linkLabel: moreAbout(p.name),
    }),
  ),
];
