/** Where to paste the widget's code on one website builder. */
export interface PlatformNote {
  platform: string;
  steps: string;
}

/**
 * Short "where to paste it" notes for the website builders most small sites use. Each says
 * where the builder keeps code that runs on every page; the docs guide has the longer version.
 */
export const PLATFORM_NOTES: readonly PlatformNote[] = [
  {
    platform: 'WordPress',
    steps: 'Install a plugin that adds code to every page, such as WPCode. Paste the code into its footer box and save.',
  },
  {
    platform: 'Shopify',
    steps: 'Go to Online Store → Themes, open the menu next to your theme and click Edit code. Open theme.liquid and paste the code just above </body>.',
  },
  {
    platform: 'Wix',
    steps: 'Go to Settings → Custom code and click Add custom code. Paste the code, choose All pages and Body - end, and apply.',
  },
  {
    platform: 'Squarespace',
    steps: 'Open Code injection in your site settings and paste the code into the Footer box.',
  },
  {
    platform: 'Webflow',
    steps: 'Open Site settings → Custom code and paste the code into Footer code. Save, then publish the site.',
  },
];

/** The docs guide the setup screen links to. */
export const WEBSITE_GUIDE_URL = 'https://docs.acruxcore.com/docs/guides/add-an-ai-assistant-to-your-website';
