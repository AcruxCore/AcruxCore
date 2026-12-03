// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RunSteps } from './RunSteps';

afterEach(cleanup);

describe('RunSteps', () => {
  it('says "Queried" for a tables-base SQL tool and "Searched" for a documents-base search', () => {
    const searchTools = new Map([
      ['search_policies', 'Policies'],
      ['query_sales', 'Sales'],
    ]);
    render(
      <RunSteps
        defaultOpen
        searchTools={searchTools}
        steps={[
          { kind: 'tool', name: 'search_policies', ok: true, preview: '[]' },
          { kind: 'tool', name: 'query_sales', ok: true, preview: '{"rows":[[3]]}' },
          { kind: 'tool', name: 'get_weather', ok: true, preview: 'sunny' },
        ]}
      />,
    );
    expect(screen.getByText('Searched Policies')).toBeTruthy();
    expect(screen.getByText('Queried Sales')).toBeTruthy();
    expect(screen.queryByText('Searched Sales')).toBeNull();
    expect(screen.getByText('Tool')).toBeTruthy();
  });
});
