import { lazy, type ComponentType } from 'react';

const RELOAD_GUARD_KEY = 'zulfi_chunk_reload';

export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      const mod = await importer();
      sessionStorage.removeItem(RELOAD_GUARD_KEY);
      return mod;
    } catch (firstErr) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      try {
        const mod = await importer();
        sessionStorage.removeItem(RELOAD_GUARD_KEY);
        return mod;
      } catch (secondErr) {
        if (typeof caches !== 'undefined') {
          await caches.delete('zulfi-lazy-chunks').catch(() => {});
        }
        if (!sessionStorage.getItem(RELOAD_GUARD_KEY)) {
          sessionStorage.setItem(RELOAD_GUARD_KEY, '1');
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
        throw secondErr ?? firstErr;
      }
    }
  });
}
