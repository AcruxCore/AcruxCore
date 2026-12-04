// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayModel } from '@/api';

/** Runware's list, as `GET /gateway/connections/:id/models` returns it. */
const RUNWARE_LIST = {
  ok: true,
  models: [
    { id: 'deepseek-v4-flash', pricing: { inputPricePerM: 0.076, outputPricePerM: 0.153, cachedInputPricePerM: 0.014 } },
    { id: 'minimax-m3', pricing: { inputPricePerM: 0.3, outputPricePerM: 1.2, cachedInputPricePerM: 0.06 } },
    { id: 'openai-gpt-5-5', pricing: { inputPricePerM: 1.25, outputPricePerM: 10 } },
    { id: 'unpriced-model' },
  ],
};

const api = vi.hoisted(() => ({
  lists: {} as Record<string, unknown>,
  updates: [] as Array<{ id: string; body: Record<string, unknown> }>,
  creates: [] as Array<Record<string, unknown>>,
}));

// Each hook returns the same object on every render, as react-query does; a fresh array per
// render would re-run the dialog's reset effect forever.
vi.mock('@/api', () => {
  const connections = {
    data: [
      { id: 'cred-rw', label: 'Runware', provider: 'runware' },
      { id: 'cred-oa', label: 'OpenAI', provider: 'openai' },
      { id: 'cred-jina', label: 'Jina', provider: 'jina' },
      { id: 'cred-co', label: 'Cohere', provider: 'cohere' },
      { id: 'cred-or', label: 'OpenRouter', provider: 'openai_compatible' },
    ],
  };
  const models = {
    data: [
      { id: 'fb-chat', publicName: 'backup-chat', upstreamModel: 'gpt-4o-mini', kind: 'chat' },
      { id: 'fb-embed', publicName: 'backup-embed', upstreamModel: 'text-embedding-3-small', kind: 'embedding' },
      { id: 'fb-rerank', publicName: 'backup-rerank', upstreamModel: 'jina-reranker-v3', kind: 'rerank' },
    ],
  };
  const create = { isPending: false, mutateAsync: async (body: Record<string, unknown>) => api.creates.push(body) };
  const update = {
    isPending: false,
    mutateAsync: async (arg: { id: string; body: Record<string, unknown> }) => api.updates.push(arg),
  };
  const listResults: Record<string, { data: unknown; isFetching: boolean }> = {};
  return {
    ApiError: class ApiError extends Error {},
    useConnections: () => connections,
    useConnectionModels: (id: string) => {
      if (listResults[id]?.data !== api.lists[id]) listResults[id] = { data: api.lists[id], isFetching: false };
      return listResults[id] ?? { data: undefined, isFetching: false };
    },
    useModels: () => models,
    useCreateModel: () => create,
    useUpdateModel: () => update,
  };
});

import { ToastProvider } from '@/ui';
import { ModelDialog } from './ModelDialog';

function gatewayModel(over: Partial<GatewayModel>): GatewayModel {
  return {
    id: 'm-1',
    publicName: 'm',
    upstreamModel: 'minimax-m3',
    credentialId: 'cred-rw',
    inputPricePerM: null,
    outputPricePerM: null,
    cachedInputPricePerM: null,
    searchPricePerK: null,
    kind: 'chat',
    fallbacks: [],
    ...over,
  } as GatewayModel;
}

function view(open: boolean, model?: GatewayModel | null) {
  return (
    <ToastProvider>
      <ModelDialog open={open} onOpenChange={() => {}} model={model} />
    </ToastProvider>
  );
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const prices = () => [field('model-in').value, field('model-out').value, field('model-cached').value];

/** Picks a row from the upstream-model list, as a click on it does. */
function pick(id: string) {
  const box = field('model-upstream');
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: id } });
  fireEvent.mouseDown(screen.getByRole('option', { name: id }));
}

beforeEach(() => {
  // jsdom has no layout, so the picker's scroll-into-view call has nothing to call.
  Element.prototype.scrollIntoView = () => {};
  api.lists = {
    'cred-rw': RUNWARE_LIST,
    'cred-oa': { ok: false, error: 'HTTP 500' },
    'cred-jina': { ok: true, models: [] },
    'cred-co': { ok: true, models: [] },
  };
  api.updates = [];
  api.creates = [];
});
afterEach(() => cleanup());

describe('ModelDialog price copy', () => {
  it('opens Edit on a model with that model’s saved prices, after editing another one', () => {
    const y = gatewayModel({ id: 'y', upstreamModel: 'openai-gpt-5-5', inputPricePerM: 0.5, outputPricePerM: 2 });
    const x = gatewayModel({ id: 'x', upstreamModel: 'minimax-m3', inputPricePerM: 0.31, outputPricePerM: 1.21 });
    const { rerender } = render(view(true, y));
    expect(prices()).toEqual(['0.5', '2', '']);
    rerender(view(false, null));
    rerender(view(true, x));
    expect(prices()).toEqual(['0.31', '1.21', '']);
    expect(screen.queryByText(/Prices copied/)).toBeNull();
  });

  it('opens New model with empty prices after editing a model', () => {
    const y = gatewayModel({ id: 'y', upstreamModel: 'openai-gpt-5-5', inputPricePerM: 0.5, outputPricePerM: 2 });
    const { rerender } = render(view(true, y));
    rerender(view(false, null));
    rerender(view(true, null));
    expect(prices()).toEqual(['', '', '']);
  });

  it('replaces the saved prices when an edit picks another upstream model', () => {
    render(view(true, gatewayModel({ inputPricePerM: 0.3, outputPricePerM: 1.2 })));
    pick('openai-gpt-5-5');
    expect(prices()).toEqual(['1.25', '10', '']);
    expect(screen.getByText(/Prices copied from Runware/).textContent).toContain('openai-gpt-5-5');
  });

  it('keeps a price typed during the edit when another upstream model is picked', () => {
    render(view(true, gatewayModel({ inputPricePerM: 0.3, outputPricePerM: 1.2 })));
    fireEvent.change(field('model-out'), { target: { value: '9' } });
    pick('openai-gpt-5-5');
    expect(prices()).toEqual(['1.25', '9', '']);
  });

  it('puts the saved prices back when an edit returns to its own upstream model', () => {
    render(view(true, gatewayModel({ inputPricePerM: 0.29, outputPricePerM: 1.19 })));
    pick('deepseek-v4-flash');
    expect(prices()).toEqual(['0.076', '0.153', '0.014']);
    pick('minimax-m3');
    expect(prices()).toEqual(['0.29', '1.19', '']);
    expect(screen.queryByText(/Prices copied/)).toBeNull();
  });

  it('clears the saved prices on save when an edit picks a model the list has no price for', async () => {
    render(view(true, gatewayModel({ inputPricePerM: 0.3, outputPricePerM: 1.2 })));
    pick('unpriced-model');
    expect(prices()).toEqual(['', '', '']);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /save/i }));
    });
    expect(api.updates[0]?.body).toMatchObject({ upstreamModel: 'unpriced-model', inputPricePerM: null, outputPricePerM: null });
  });

  it('shows no copy note when every price was typed before the pick', () => {
    render(view(true, null));
    fireEvent.change(field('model-in'), { target: { value: '1' } });
    fireEvent.change(field('model-out'), { target: { value: '2' } });
    fireEvent.change(field('model-cached'), { target: { value: '0.5' } });
    pick('minimax-m3');
    expect(prices()).toEqual(['1', '2', '0.5']);
    expect(screen.queryByText(/Prices copied/)).toBeNull();
  });

  it('names the provider the prices came from after the credential changes', () => {
    render(view(true, null));
    pick('minimax-m3');
    fireEvent.change(field('model-cred'), { target: { value: 'cred-oa' } });
    expect(prices()).toEqual(['0.3', '1.2', '0.06']);
    expect(screen.getByText(/Prices copied/).textContent).toContain('Runware');
    expect(screen.queryByText(/Prices copied from OpenAI/)).toBeNull();
  });
});

describe('ModelDialog kind', () => {
  it('registers no model until a kind is picked', async () => {
    render(view(true));
    const kind = screen.getByLabelText('Kind') as HTMLSelectElement;
    expect(kind.value).toBe('');
    // Runware cannot rerank, so Rerank is not offered.
    expect(Array.from(kind.options).map((o) => o.textContent)).toEqual(['Choose a kind', 'Chat', 'Embedding', 'Decision']);
    fireEvent.change(field('model-public'), { target: { value: 'embedder' } });
    pick('minimax-m3');
    const register = screen.getByRole('button', { name: 'Register model' }) as HTMLButtonElement;
    expect(register.disabled).toBe(true);
    fireEvent.change(kind, { target: { value: 'embedding' } });
    expect(register.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    });
    expect(api.creates[0]).toMatchObject({ publicName: 'embedder', kind: 'embedding' });
  });

  it('offers only Rerank on a Jina credential, and asks for the reranker id', async () => {
    render(view(true));
    const kind = screen.getByLabelText('Kind') as HTMLSelectElement;
    fireEvent.change(field('model-cred'), { target: { value: 'cred-jina' } });
    expect(kind.value).toBe('');
    expect(Array.from(kind.options).map((o) => o.textContent)).toEqual(['Choose a kind', 'Rerank']);
    fireEvent.change(kind, { target: { value: 'rerank' } });
    expect(screen.getByText(/Jina has no model list/)).toBeTruthy();

    fireEvent.change(field('model-public'), { target: { value: 'reranker' } });
    fireEvent.change(field('model-upstream'), { target: { value: 'jina-reranker-v3' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    });
    expect(api.creates[0]).toMatchObject({ publicName: 'reranker', upstreamModel: 'jina-reranker-v3', credentialId: 'cred-jina', kind: 'rerank' });

    // Back on another credential, Rerank no longer fits, so the kind must be picked again.
    fireEvent.change(field('model-cred'), { target: { value: 'cred-oa' } });
    expect(kind.value).toBe('');
  });

  it('offers only Rerank on a Cohere credential, with its own reranker id hint', () => {
    render(view(true));
    const kind = screen.getByLabelText('Kind') as HTMLSelectElement;
    fireEvent.change(field('model-cred'), { target: { value: 'cred-co' } });
    expect(Array.from(kind.options).map((o) => o.textContent)).toEqual(['Choose a kind', 'Rerank']);
    expect(screen.getByText(/Cohere has no model list/)).toBeTruthy();
    expect((field('model-upstream') as HTMLInputElement).placeholder).toBe('rerank-v3.5');
  });

  it('offers every kind, Rerank included, on an OpenAI-compatible credential such as OpenRouter', () => {
    render(view(true));
    const kind = screen.getByLabelText('Kind') as HTMLSelectElement;
    fireEvent.change(field('model-cred'), { target: { value: 'cred-or' } });
    expect(Array.from(kind.options).map((o) => o.textContent)).toEqual(['Choose a kind', 'Chat', 'Embedding', 'Decision', 'Rerank']);
    fireEvent.change(kind, { target: { value: 'rerank' } });
    expect((field('model-upstream') as HTMLInputElement).placeholder).toBe('cohere/rerank-v3.5');
  });

  it('opens Edit on the model’s own kind and sends a changed one', async () => {
    render(view(true, gatewayModel({ kind: 'decision' })));
    const kind = screen.getByLabelText('Kind') as HTMLSelectElement;
    expect(kind.value).toBe('decision');
    fireEvent.change(kind, { target: { value: 'chat' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /save/i }));
    });
    expect(api.updates[0]?.body).toMatchObject({ kind: 'chat' });
  });
});

describe('ModelDialog price fields by kind', () => {
  it('shows a per-token and a per-search price for a rerank model, and sends both', async () => {
    render(view(true));
    fireEvent.change(field('model-cred'), { target: { value: 'cred-co' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'rerank' } });
    expect(field('model-in')).toBeTruthy();
    expect(field('model-search')).toBeTruthy();
    expect(field('model-out')).toBeNull();
    expect(field('model-cached')).toBeNull();
    expect(screen.getByText(/billed per 1M input tokens/i)).toBeTruthy();
    expect(screen.getByText(/billed per search/i)).toBeTruthy();
    expect(screen.queryByText(/If either price is blank/)).toBeNull();

    fireEvent.change(field('model-public'), { target: { value: 'cohere-rerank' } });
    fireEvent.change(field('model-upstream'), { target: { value: 'rerank-v3.5' } });
    fireEvent.change(field('model-search'), { target: { value: '2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    });
    expect(api.creates[0]).toMatchObject({ credentialId: 'cred-co', kind: 'rerank', searchPricePerK: 2 });
    expect(api.creates[0]).not.toHaveProperty('inputPricePerM');
  });

  it('clears a saved search price when the field is emptied on edit', async () => {
    render(view(true, gatewayModel({ kind: 'rerank', credentialId: 'cred-co', provider: 'cohere', searchPricePerK: 2 })));
    expect((field('model-search') as HTMLInputElement).value).toBe('2');
    fireEvent.change(field('model-search'), { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /save/i }));
    });
    expect(api.updates[0]?.body).toMatchObject({ searchPricePerK: null });
  });

  it('shows no search price for a chat model', () => {
    render(view(true));
    expect(field('model-search')).toBeNull();
  });

  it('shows the input price only for an embedding model, and all three for chat', () => {
    render(view(true));
    expect(field('model-out')).toBeTruthy();
    expect(field('model-cached')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'embedding' } });
    expect(field('model-in')).toBeTruthy();
    expect(field('model-out')).toBeNull();
    expect(field('model-cached')).toBeNull();
  });

  it('shows the input and output prices for a decision model, and registers them', async () => {
    render(view(true));
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'decision' } });
    expect(field('model-cached')).toBeNull();
    expect(screen.getAllByText("Your provider's price. If either price is blank, the cost your provider reports is used.")).toHaveLength(2);
    fireEvent.change(field('model-public'), { target: { value: 'decider' } });
    fireEvent.change(field('model-upstream'), { target: { value: 'typesafe/jev-1.14' } });
    fireEvent.change(field('model-in'), { target: { value: '0.042' } });
    fireEvent.change(field('model-out'), { target: { value: '0' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    });
    expect(api.creates[0]).toMatchObject({ kind: 'decision', inputPricePerM: 0.042, outputPricePerM: 0 });
  });
});

describe('ModelDialog fallbacks', () => {
  const fallbackNames = () =>
    Array.from(document.querySelectorAll('#model-fallbacks label .font-mono')).map((n) => n.textContent);

  it('lists only models of the kind picked, and sends no fallback of another kind', async () => {
    render(view(true));
    expect(fallbackNames()).toEqual([]);
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'chat' } });
    expect(fallbackNames()).toEqual(['backup-chat']);
    fireEvent.click(screen.getByRole('checkbox'));

    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'embedding' } });
    expect(fallbackNames()).toEqual(['backup-embed']);
    fireEvent.change(field('model-public'), { target: { value: 'embedder' } });
    pick('minimax-m3');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    });
    expect(api.creates[0]).toMatchObject({ kind: 'embedding', fallbackModelIds: [] });
  });
});
