import { useSyncExternalStore } from 'react';

/** WCAG 2.3.3: people who ask the OS for less motion get instant view changes (D38, #12). */
const media =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;

/** Whether the OS asks for reduced motion right now; for code outside React. */
export const prefersReducedMotion = () => media?.matches ?? false;

function subscribe(fn: () => void) {
  media?.addEventListener('change', fn);
  return () => media?.removeEventListener('change', fn);
}

/** Whether the OS asks for reduced motion; re-renders when the setting changes. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false);
}

/** How long a pan or zoom the user asked for (fit, zoom to 100%) glides, unless motion is reduced. */
export const VIEW_ANIMATION_MS = 200;
