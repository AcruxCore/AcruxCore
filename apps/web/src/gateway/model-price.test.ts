import { describe, expect, it } from 'vitest';
import { PRICE_FIELD_HINT, modelPriceText, priceBilling } from './model-price';

describe('modelPriceText', () => {
  it('shows both prices per million tokens, with no warning', () => {
    expect(modelPriceText(0.1, 0.5)).toEqual({
      text: 'in $0.1 / out $0.5 per 1M',
      warning: null,
    });
  });

  // Issue #594: a team can enter its provider's cached rate; the line shows it when set.
  it('shows the cached input price between the two when the model has one', () => {
    expect(modelPriceText(1.4, 4.4, 0.26).text).toBe('in $1.4 / cached $0.26 / out $4.4 per 1M');
    expect(modelPriceText(1.4, 4.4, null).text).toBe('in $1.4 / out $4.4 per 1M');
  });

  // Issue #825: a team model without both prices also blocks the built-in price list for
  // SDK and OTLP spans that name it, so the warning covers traces as well as gateway calls.
  it('says plainly that an unpriced model is counted as $0', () => {
    const result = modelPriceText(null, null);
    expect(result.text).toBe('no price set');
    expect(result.warning).toBe(
      'Calls through this model are counted as $0 in Usage and budgets. Traced spans for this model get no cost either.',
    );
  });

  // The gateway logs a null cost when either price is missing, so the whole call counts
  // as $0 — not only the missing side.
  it('warns that a model with one missing price is counted as $0 for the whole call', () => {
    expect(modelPriceText(0.1, null)).toEqual({
      text: 'in $0.1 / out — per 1M',
      warning:
        'No output price set, so calls through this model are counted as $0 in Usage and budgets — input tokens included. Traced spans for this model get no cost either.',
    });
    expect(modelPriceText(null, 0.5).warning).toBe(
      'No input price set, so calls through this model are counted as $0 in Usage and budgets — output tokens included. Traced spans for this model get no cost either.',
    );
  });
});

describe('PRICE_FIELD_HINT', () => {
  // Shown under each price field in the model dialog. One blank price zeroes the whole
  // call, so the hint must not read as if only that field's tokens are free.
  it('says one unknown price makes the whole call $0', () => {
    expect(PRICE_FIELD_HINT).toBe("Your provider's price. If either price is blank, the whole call counts as $0.");
  });
});

// Embedding and rerank calls are billed on input tokens only (costUsd = tokens / 1e6 x
// inputPricePerM), so a missing output price costs nothing. A decision call is costed at the
// team's prices when both are set, and at the provider's reported cost otherwise.
describe('modelPriceText by kind', () => {
  it('maps each kind to what bills it', () => {
    expect(priceBilling('chat')).toBe('input-output');
    expect(priceBilling('embedding')).toBe('input');
    expect(priceBilling('rerank')).toBe('input');
    expect(priceBilling('decision')).toBe('decision');
  });

  it('does not warn about the output price of an input-only model', () => {
    expect(modelPriceText(0.02, null, null, 'rerank')).toEqual({ text: 'in $0.02 per 1M', warning: null });
    expect(modelPriceText(0.02, null, null, 'embedding').warning).toBeNull();
  });

  it('warns about the input price of an input-only model that has none', () => {
    const w = modelPriceText(null, null, null, 'rerank');
    expect(w.text).toBe('no price set');
    expect(w.warning).toMatch(/^No input price set, so calls through this model are counted as \$0/);
    expect(w.warning).not.toMatch(/output/);
  });

  it('shows the per-search price of a rerank model that is billed by the search, with no warning', () => {
    // Cohere rerank-v3.5 is billed per search, so its model has a search price and no input price.
    expect(modelPriceText(null, null, null, 'rerank', 2)).toEqual({ text: '$2 per 1K searches', warning: null });
    expect(modelPriceText(0.02, null, null, 'rerank', 2)).toEqual({
      text: 'in $0.02 per 1M / $2 per 1K searches',
      warning: null,
    });
  });

  it('reads the per-search price only for a rerank model, as the gateway does', () => {
    expect(modelPriceText(null, null, null, 'embedding', 2).text).toBe('no price set');
  });

  it("shows a decision model's prices when both are set, and the provider's cost otherwise, never warning", () => {
    expect(modelPriceText(0.042, 0, null, 'decision')).toEqual({ text: 'in $0.042 / out $0 per 1M', warning: null });
    expect(modelPriceText(null, null, null, 'decision')).toEqual({ text: 'cost reported by the provider', warning: null });
    expect(modelPriceText(0.042, null, null, 'decision')).toEqual({ text: 'cost reported by the provider', warning: null });
  });

  it('keeps the chat warning when the kind is chat', () => {
    expect(modelPriceText(0.1, null, null, 'chat').warning).toMatch(/No output price set/);
  });
});
