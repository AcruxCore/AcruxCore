// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { LandingPage } from './LandingPage';

afterEach(cleanup);

describe('LandingPage agent block', () => {
  it('sends its two buttons to the website-assistant and agents pages', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Add an assistant to my website' }).getAttribute('href')).toBe(
      '/website-assistant',
    );
    expect(screen.getByRole('link', { name: 'See how the agent works' }).getAttribute('href')).toBe('/features/agents');
  });
});
