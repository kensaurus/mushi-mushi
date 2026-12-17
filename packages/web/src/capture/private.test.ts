/**
 * One idea of "private" for every capture path: `data-mushi-private`, its three older aliases, password
 * and card fields, then whatever the host adds. A host's lists only add; a selector the browser rejects
 * counts as private.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ALWAYS_PRIVATE, holdsPrivate, isPrivate, PRIVATE_MARKERS, privateSelector } from './private';

afterEach(() => {
  document.body.innerHTML = '';
});

const MARKERS = ['data-mushi-private', 'data-private', 'data-mushi-mask', 'data-mushi-redact'];

describe('isPrivate', () => {
  it.each(MARKERS)('%s makes an area private, and everything inside it', (attr) => {
    document.body.innerHTML = `<section ${attr}><p><b id="in">x</b></p></section><p id="out">y</p>`;
    expect(isPrivate(document.getElementById('in'), privateSelector())).toBe(true);
    expect(isPrivate(document.getElementById('out'), privateSelector())).toBe(false);
  });

  it('password and card fields are private', () => {
    document.body.innerHTML = '<input id="pw" type="password"><input id="cc" autocomplete="cc-number"><input id="q">';
    const selector = privateSelector();
    expect(isPrivate(document.getElementById('pw'), selector)).toBe(true);
    expect(isPrivate(document.getElementById('cc'), selector)).toBe(true);
    expect(isPrivate(document.getElementById('q'), selector)).toBe(false);
  });

  it("a host's redact, mask and block selectors add to the floor", () => {
    document.body.innerHTML = '<p id="a" class="acct">1</p><p id="m" class="m">2</p><p id="b" class="b">3</p>';
    const selector = privateSelector({ redactSelectors: ['.acct'], maskSelectors: ['.m'], blockSelectors: ['.b'] });
    for (const id of ['a', 'm', 'b']) expect(isPrivate(document.getElementById(id), selector), id).toBe(true);
  });

  it('an empty host list removes nothing, data-mushi-redact included', () => {
    document.body.innerHTML = '<div data-mushi-redact><p id="r">x</p></div>';
    expect(isPrivate(document.getElementById('r'), privateSelector({ redactSelectors: [] }))).toBe(true);
  });

  it('a selector the browser rejects counts as private', () => {
    // A browser throws a SyntaxError for a bad selector; the test DOM is more lenient, so throw as it would.
    const rejects = (): never => {
      throw new SyntaxError('is not a valid selector');
    };
    const el = { closest: rejects, querySelector: rejects } as unknown as Element;
    expect(isPrivate(el, '.host-selector')).toBe(true);
    expect(holdsPrivate(el, '.host-selector')).toBe(true);
  });

  it('nothing to check is not private', () => {
    expect(isPrivate(null, privateSelector())).toBe(false);
  });
});

describe('holdsPrivate', () => {
  it('is true for an element that holds a private area', () => {
    document.body.innerHTML = '<div id="card">Card <b data-mushi-private>Jane</b></div><div id="plain">Plain</div>';
    expect(holdsPrivate(document.getElementById('card')!, privateSelector())).toBe(true);
    expect(holdsPrivate(document.getElementById('plain')!, privateSelector())).toBe(false);
  });
});

it('the floor names every marker, data-mushi-private first', () => {
  expect(PRIVATE_MARKERS.split(',')[0]).toBe('[data-mushi-private]');
  for (const attr of MARKERS) expect(ALWAYS_PRIVATE).toContain(`[${attr}]`);
});
