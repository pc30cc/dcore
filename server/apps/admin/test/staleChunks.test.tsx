import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { isChunkLoadError, reloadOnceForNewBuild } from '../src/lib/staleChunks';
import { RouteError } from '../src/pages/RouteError';
import { routes } from '../src/routes';

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function Thrower({ error }: { error: Error }): never {
  throw error;
}

function mount(error: Error) {
  window.localStorage.setItem('admin.locale', 'en');
  const router = createMemoryRouter([{ path: '/', element: <Thrower error={error} />, errorElement: <RouteError /> }]);
  return render(
    <I18nProvider>
      <RouterProvider router={router} />
    </I18nProvider>,
  );
}

describe('a page from an older build', () => {
  it('knows the browsers\u2019 failed dynamic imports from other errors', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/FlagsPage-Ds28GDYd.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css'))).toBe(true);
    expect(isChunkLoadError(new TypeError('undefined is not a function'))).toBe(false);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(false);
  });

  it('reloads once, then not again within the window', () => {
    const reload = vi.fn();
    expect(reloadOnceForNewBuild(1_000_000, reload)).toBe(true);
    expect(reloadOnceForNewBuild(1_005_000, reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForNewBuild(1_020_000, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('shows the reload card when the reload already happened', () => {
    window.sessionStorage.setItem('panel.chunkReloadAt', String(Date.now()));
    mount(new TypeError('Failed to fetch dynamically imported module: https://x/assets/FlagsPage.js'));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: /reload/i })).toBeTruthy();
  });

  it('shows a page error with a reload button, not the router\u2019s developer page', () => {
    mount(new Error('boom'));
    expect(screen.getByRole('alert').textContent).not.toContain('boom');
    expect(screen.getByRole('button', { name: /reload/i })).toBeTruthy();
  });

  it('gives every top-level route an error element', () => {
    for (const route of routes) expect(route.errorElement, route.path).toBeTruthy();
  });
});
