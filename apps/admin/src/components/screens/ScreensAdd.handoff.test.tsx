/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/screens/ScreensAdd.handoff.test.tsx
 * PURPOSE: Covers retry ownership for a screenshot-folder review whose server
 *          handoff could not be confirmed.
 *
 * OVERVIEW:
 * - Starts ScreensAdd with one prepared screenshot.
 * - Verifies an unconfirmed start keeps the saved upload attempt.
 * - Verifies the retry hands the same run back to the server.
 *
 * DEPENDENCIES:
 * - React DOM for the component interaction.
 * - Vitest mocks for the Screens upload helpers.
 *
 * USAGE:
 * - Run through the admin Vitest suite.
 *
 * TECHNICAL DETAILS:
 * - The first handoff returns contact=lost and handoff=unconfirmed.
 * - The next click must call resumeUploadReview with the original run id.
 *
 * NOTES:
 * - File reading and image upload are outside this focused ownership test.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  forgetAttempt: vi.fn(),
  rememberAttempt: vi.fn(),
  resumeUploadReview: vi.fn(),
  uploadScreens: vi.fn(),
}));

vi.mock('../../lib/screens', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  forgetAttempt: mocks.forgetAttempt,
  rememberAttempt: mocks.rememberAttempt,
  resumeUploadReview: mocks.resumeUploadReview,
  uploadScreens: mocks.uploadScreens,
}));

import { ScreensAdd } from './ScreensAdd';

const prepared = {
  screens: [
    {
      key: '/home',
      file: new File(['png'], 'home.png', { type: 'image/png' }),
      facts: {
        key: '/home',
        path: '/home',
        label: 'Home',
        title: 'Home',
        headings: [],
        text: '',
        controls: [],
        settleMs: null,
        axe: null,
        overflowX: false,
        consoleErrors: 0,
        cls: 0,
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  build: {},
  duplicates: [],
  rejected: [],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:screen') });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  mocks.forgetAttempt.mockReset();
  mocks.rememberAttempt.mockReset();
  mocks.resumeUploadReview.mockReset();
  mocks.uploadScreens.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('an unconfirmed server handoff', () => {
  it('keeps the upload attempt and retries the same run until ownership is confirmed', async () => {
    mocks.uploadScreens.mockResolvedValue({
      runId: '20261213-100000-ab12',
      reviewed: 0,
      errors: ['The review may have started.'],
      contact: 'lost',
      handoff: 'unconfirmed',
    });
    mocks.resumeUploadReview.mockResolvedValue({
      runId: '20261213-100000-ab12',
      reviewed: 1,
      errors: [],
    });
    const onDone = vi.fn();
    act(() => {
      root.render(
        createElement(ScreensAdd, {
          projectId: 'p1',
          appName: 'Shop',
          initial: prepared,
          onDone,
        }),
      );
    });

    const button = () =>
      [...host.querySelectorAll('button')].find(
        (item) =>
          item.textContent?.includes('Review') || item.textContent?.includes('Try server handoff'),
      )!;
    await act(async () => button().click());
    expect(mocks.forgetAttempt).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Try server handoff again');

    await act(async () => button().click());
    expect(mocks.resumeUploadReview).toHaveBeenCalledWith(
      'p1',
      '20261213-100000-ab12',
      'Shop',
      1,
      expect.any(Function),
    );
    expect(mocks.uploadScreens).toHaveBeenCalledTimes(1);
    expect(mocks.forgetAttempt).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith('20261213-100000-ab12');
  });

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('keeps the files after a partial review this page ran, and forgets them after the server reviewed', async () => {
    const render = () =>
      act(() => {
        root.render(createElement(ScreensAdd, { projectId: 'p1', appName: 'Shop', initial: prepared, onDone: vi.fn() }));
      });
    const review = () => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('Review'))!;
    mocks.uploadScreens.mockResolvedValue({ runId: 'r1', reviewed: 0, errors: ['Home: not reviewed'], by: 'page' });
    render();
    await act(async () => review().click());
    expect(mocks.forgetAttempt).not.toHaveBeenCalled();
    mocks.uploadScreens.mockResolvedValue({ runId: 'r2', reviewed: 0, errors: ['/home: The model did not answer.'] });
    await act(async () => review().click());
    expect(mocks.forgetAttempt).toHaveBeenCalledTimes(1);
  });

  // mushi-report: 7e8b054a-6842-4f4e-8d18-a85f225cedbe
  it('shows why a close was refused while the server retries', async () => {
    mocks.uploadScreens.mockImplementation(async (_projectId, _screens, _opts, onProgress) => {
      onProgress({ step: 'grouping', done: 1, total: 1, server: true, closeError: 'The run is locked.' });
      return { runId: 'r1', reviewed: 1, errors: [] };
    });
    act(() => {
      root.render(createElement(ScreensAdd, { projectId: 'p1', appName: 'Shop', initial: prepared, onDone: vi.fn() }));
    });
    const review = () => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('Review'))!;
    await act(async () => review().click());
    expect(host.textContent).toContain('The check could not be closed: The run is locked.');
  });
});
