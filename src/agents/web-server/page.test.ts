import { describe, it, expect } from 'vitest';
import type { OpenPullRequest } from '../../github.ts';
import { PR_DROPDOWNS } from './open-prs.ts';
import { PAGE_TEMPLATE_PATH, renderPage, renderPrSelects } from './page.ts';
import { readFileSync, existsSync } from 'node:fs';

const pr = (number: number, title = `PR ${number}`): OpenPullRequest => ({
  number,
  title,
  url: `https://github.com/andrzejressel/ai-factory-ts/pull/${number}`,
  headRef: `branch-${number}`,
  draft: false,
});

describe('renderPage', () => {
  it('loads the template from a separate HTML file next to the module', () => {
    expect(PAGE_TEMPLATE_PATH.endsWith('page.html')).toBe(true);
    expect(existsSync(PAGE_TEMPLATE_PATH)).toBe(true);
    expect(readFileSync(PAGE_TEMPLATE_PATH, 'utf8')).toContain('<!doctype html>');
  });

  it('uses Bootstrap from the locally served npm package', () => {
    const html = renderPage();

    expect(html).toContain('href="/vendor/bootstrap.min.css"');
  });

  it('renders one form per agent, each posting to its own route', () => {
    const html = renderPage();

    for (const route of [
      '/research',
      '/agents-update',
      '/pr-agent',
      '/pr-merge-main',
      '/pr-fix-failed-actions',
      '/pr-review',
      '/issue-refiner',
    ]) {
      expect(html).toContain(`@post('${route}')`);
    }
  });

  it('gives every agent its own status container', () => {
    const html = renderPage();

    for (const id of [
      'research-status',
      'agents-update-status',
      'pr-agent-status',
      'pr-merge-main-status',
      'pr-fix-failed-actions-status',
      'pr-review-status',
      'issue-refiner-status',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it('replaces every PR dropdown placeholder with a bound select', () => {
    const html = renderPage({ pullRequests: [pr(1, 'First')] });

    expect(html).not.toContain('{{prSelect:');
    for (const dropdown of PR_DROPDOWNS) {
      expect(html).toContain(`<select id="${dropdown.id}"`);
      expect(html).toContain(`#1 — First</option>`);
    }
  });

  it('fills in the browser-side refresh interval in seconds', () => {
    const html = renderPage({ openPrsRefreshIntervalMs: 30_000 });

    expect(html).not.toContain('{{openPrsRefreshSeconds}}');
    expect(html).toContain('data-on-interval__duration.30s.leading="@get(\'/open-prs\')"');
  });

  it('defaults the refresh interval to one minute', () => {
    expect(renderPage()).toContain('data-on-interval__duration.60s');
  });

  it('puts each busy indicator on the same element as its submit handler', () => {
    // Datastar matches the SSE `started`/`finished` events of an action against the id of
    // the element the action was triggered on, so `data-indicator` must sit next to
    // `data-on:submit` or the busy signal never flips.
    const html = renderPage();

    const forms = html.match(/<form\b[\s\S]*?<\/form>/g) ?? [];
    expect(forms).toHaveLength(7);

    for (const form of forms) {
      const submit = form.match(/data-on:submit="@post\('([^']+)'\)"/);
      const indicator = form.match(/data-indicator:([a-z-]+)-busy/);
      expect(submit, form).not.toBeNull();
      expect(indicator, form).not.toBeNull();

      const camel = indicator![1].replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      expect(submit![1].endsWith(indicator![1])).toBe(true);

      const button = form.match(/<button\b[\s\S]*?>/)?.[0] ?? '';
      expect(button).toContain(`data-attr:disabled="$${camel}Busy"`);
    }
  });
});

describe('renderPrSelects', () => {
  it('throws for an unknown PR dropdown signal in the template', () => {
    expect(() => renderPrSelects('{{prSelect:nope}}', [])).toThrow(/No PR dropdown defined/);
  });

  it('leaves text without placeholders untouched', () => {
    expect(renderPrSelects('<p>hello</p>', [])).toBe('<p>hello</p>');
  });
});
