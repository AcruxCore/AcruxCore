// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { GatewayModel } from '@/api';
import { QuerySettingsFields } from './QuerySettingsFields';

afterEach(cleanup);

describe('QuerySettingsFields reranker hint', () => {
  it('does not name Jina as the key that is billed, because a reranker can be on Cohere or OpenRouter', () => {
    const cohere = { id: 'm-rerank', publicName: 'cohere-rerank', kind: 'rerank', provider: 'cohere' } as GatewayModel;
    render(
      <QuerySettingsFields
        idPrefix="kb1"
        value={{ topK: 4, rerankModelId: 'm-rerank', deciderModelId: null, deciderThreshold: 0.5 }}
        onChange={() => {}}
        models={[]}
        rerankModels={[cohere]}
      />,
    );
    expect(screen.queryByText(/Jina key/)).toBeNull();
    expect(screen.getByText('Reorders the closest chunks by relevance, billed to the key its model is registered on.')).toBeTruthy();
  });
});
