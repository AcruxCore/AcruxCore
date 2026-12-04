// The site assistant's widget tag that both Docusaurus sites share (site-shared.ts).
// siteAssistantHeadTags() reads the environment each time it is called.
import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';
import {siteAssistantHeadTags} from '../site-shared.ts';

const saved = {id: process.env.SITE_ASSISTANT_EMBED_ID, env: process.env.NODE_ENV};

describe('siteAssistantHeadTags', () => {
  afterEach(() => {
    process.env.SITE_ASSISTANT_EMBED_ID = saved.id;
    process.env.NODE_ENV = saved.env;
    if (saved.id === undefined) delete process.env.SITE_ASSISTANT_EMBED_ID;
    if (saved.env === undefined) delete process.env.NODE_ENV;
  });

  it('loads the widget from acruxcore.com with the embed id in a production build', () => {
    process.env.SITE_ASSISTANT_EMBED_ID = 'emb_abc123';
    process.env.NODE_ENV = 'production';
    assert.deepEqual(siteAssistantHeadTags(), [
      {tagName: 'script', attributes: {src: 'https://acruxcore.com/widget.js', 'data-agent': 'emb_abc123', async: true}},
    ]);
  });

  it('adds nothing when no id is set', () => {
    delete process.env.SITE_ASSISTANT_EMBED_ID;
    process.env.NODE_ENV = 'production';
    assert.deepEqual(siteAssistantHeadTags(), []);
  });

  it('adds nothing outside a production build, so docusaurus start never runs the agent', () => {
    process.env.SITE_ASSISTANT_EMBED_ID = 'emb_abc123';
    process.env.NODE_ENV = 'development';
    assert.deepEqual(siteAssistantHeadTags(), []);
  });

  it('ignores a value that is not an emb_ id instead of writing it into the page', () => {
    process.env.SITE_ASSISTANT_EMBED_ID = 'emb_x" onload="alert(1)';
    process.env.NODE_ENV = 'production';
    assert.deepEqual(siteAssistantHeadTags(), []);
  });
});
