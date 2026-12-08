/**
 * A product video on the marketing site, described once.
 *
 * The page that plays it renders the player from these values and
 * `structured-data.ts` describes the same file as a VideoObject, so the
 * player and the JSON-LD cannot point at different files or disagree on
 * the length.
 */
export interface DemoVideo {
  /**
   * Absolute URL of the MP4, served from object storage (Cloudflare R2).
   *
   * Deliberately **not** bundled: the file is a regenerated artifact, so
   * committing it would add a multi-megabyte blob to git history on every
   * re-record. It is also not a YouTube embed — that costs ~1.5 MB of
   * third-party JavaScript plus cookies, more page weight than the video
   * itself, and its end screen links visitors away from the page.
   *
   * Empty string = the section is not rendered at all and no
   * VideoObject is emitted, so the page can never ship a player or a schema
   * pointing at a URL that 404s. Set this once the object is live.
   *
   * Served from the `acruxcore-media` bucket via the `media.acruxcore.com`
   * custom domain — a **subdomain** on purpose. Connecting the bare apex to a
   * bucket replaces the root hostname route and takes the whole site offline;
   * that is not hypothetical, it happened on 2026-07-28.
   *
   * Cloudflare returns this with `max-age=14400`, so re-uploading under the
   * same key leaves stale copies at the edge for up to four hours. Either purge
   * the cache or upload under a new dated key and update this line.
   */
  url: string;
  /**
   * Same-origin poster path, also the VideoObject thumbnail. Poster and
   * captions are same-origin because both are small and needed before playback.
   */
  poster: string;
  /** Same-origin WebVTT captions path. */
  captions: string;
  /** Length in whole seconds, emitted as the VideoObject's ISO 8601 duration. */
  durationSeconds: number;
  /** `YYYY-MM-DD` the current cut went live. Update it when the file is replaced. */
  uploadDate: string;
  /** The video's title, as the section heading names it. */
  name: string;
  /** What the video shows, as the section's intro paragraph says it. */
  description: string;
}

/**
 * The home page video: AcruxCore reads talhaanwar.com and builds a chat assistant
 * from its pages, a visitor asks a question on the real site, the answer's trace
 * shows each step, and one line added to the agent's prompt, promoted to production,
 * changes the next answer. Filmed in one take on a local stack, so the setup, the
 * answers and the trace in it are real. The source is in
 * `~/Videos/acruxcore-home-2026-12/source/`, outside the repo.
 */
export const HOME_VIDEO: DemoVideo = {
  url: 'https://media.acruxcore.com/acruxcore-overview-2026-12-08.mp4',
  poster: '/media/acruxcore-overview-poster.jpg',
  captions: '/media/acruxcore-overview.vtt',
  durationSeconds: 98,
  uploadDate: '2026-12-08',
  name: 'From a website’s address to a fixed answer.',
  description:
    'AcruxCore reads the nine pages of talhaanwar.com and builds a chat assistant for the site. A visitor asks a question, and the trace shows each step of the answer. One line added to the agent’s prompt and promoted to production changes the next answer, with no deploy.',
};

/**
 * The platform video on `/platform`: one wrong answer from a small support app,
 * followed from its trace to a promoted fix. Filmed in one take on a local stack,
 * so every answer, score and audit row in it came from a real run.
 */
export const DEMO_VIDEO: DemoVideo = {
  url: 'https://media.acruxcore.com/platform-round-trip-2026-12-08.mp4',
  poster: '/media/platform-round-trip-poster.jpg',
  captions: '/media/platform-round-trip.vtt',
  durationSeconds: 89,
  uploadDate: '2026-12-08',
  name: 'One wrong answer, from the trace to a fixed prompt.',
  description:
    'A small support app sorts tickets through the AcruxCore gateway, and two come back with the wrong priority. A thumbs-down on each becomes a dataset, AcruxCore writes two rewrites of the prompt and scores them against the live version, and promoting the winner fixes the app with no deploy.',
};

/**
 * The website assistant demo on `/website-assistant`, filmed on a local stack with
 * the visitor's page and the team's dashboard side by side: a visitor asks for a
 * person, a teammate clicks Take and they talk in the same chat window; the
 * teammate closes the chat and goes Away, and the next visitor who asks for a
 * person leaves an email that shows on the Leads tab. It is narrated (ElevenLabs,
 * Charlie) and each scene is timed to its line; a scene that plays faster than real
 * time carries a "Shown Nx faster" badge. The captions are the narration.
 *
 * The MP4 is uploaded as `website-assistant-handover-2026-12-08.mp4` in the media
 * bucket. The source file is kept outside the repo, like the intro video's.
 */
export const WEBSITE_ASSISTANT_VIDEO: DemoVideo = {
  url: 'https://media.acruxcore.com/website-assistant-handover-2026-12-08.mp4',
  poster: '/media/website-assistant-handover-poster.jpg',
  captions: '/media/website-assistant-handover.vtt',
  durationSeconds: 43,
  uploadDate: '2026-12-08',
  name: 'A visitor asks for a person, and your team answers.',
  description:
    'A visitor asks for a person, a teammate takes the chat from the dashboard and they talk in the same window. With nobody Available, the next visitor leaves an email, and the lead shows on the Leads tab.',
};

/**
 * The agents demo on `/features/agents`, filmed in the dashboard on a local stack:
 * the Help desk agent's settings, one question asked in its chat with the steps
 * appearing as they run (a SQL query over the orders spreadsheet, a search of the
 * policy documents and a convert_currency call), one step opened, and the run's
 * trace. Narrated with the same voice and pipeline as {@link WEBSITE_ASSISTANT_VIDEO}.
 *
 * The MP4 is uploaded as `agents-help-desk-run-2026-12-08.mp4` in the media bucket. The
 * source file and the scripts that made it are kept outside the repo, like the others.
 */
export const AGENTS_VIDEO: DemoVideo = {
  url: 'https://media.acruxcore.com/agents-help-desk-run-2026-12-08.mp4',
  poster: '/media/agents-help-desk-run-poster.jpg',
  captions: '/media/agents-help-desk-run.vtt',
  durationSeconds: 67,
  uploadDate: '2026-12-08',
  name: 'An agent from its settings to a chat on your website.',
  description:
    'Help desk answers the customers of an outdoor-gear web shop. In the dashboard it answers a question about a late order with SQL, a policy search and an HTTP tool, and the trace shows each step. Then one script tag puts the same agent on the shop’s website, where a visitor asks it a question.',
};
