/** GSAP loads after hydration, never with the page. The motion layer sits on a page that
 *  already works without it (PLAN §22: R1 has no scroll animation, R2 adds it), and the
 *  180 KB first-load budget (§11.1) has no room for GSAP's 46 KB.
 *
 *  Never `import { gsap } from 'gsap'` in a component: that puts it back in the first load.
 *  Use useGsap (useGSAP's contract: one context, reverted when a dependency changes). */

import { useEffect, type DependencyList, type RefObject } from 'react';
import type { gsap as Gsap } from 'gsap';
import type { ScrollTrigger as ScrollTriggerType } from 'gsap/ScrollTrigger';
import { lenisStore } from './lenis-store';

export interface Gs { gsap: typeof Gsap; ScrollTrigger: typeof ScrollTriggerType }

let loading: Promise<Gs> | undefined;
let ready: Gs | undefined;
/** GSAP if it has already arrived, without loading it (the theme lever pauses it). */
export const gsapIfLoaded = () => ready;

/** Weak devices (html[data-lite]) fetch GSAP only once the page has loaded and the main thread
 *  is idle: the first seconds belong to reading and tapping, and the motion follows. */
const whenIdleAfterLoad = () => new Promise<void>((resolve) => {
  if (typeof document === 'undefined' || !('lite' in document.documentElement.dataset)) return resolve();
  const idle = () => ('requestIdleCallback' in window ? requestIdleCallback(() => resolve(), { timeout: 2500 }) : setTimeout(resolve, 1200));
  if (document.readyState === 'complete') idle(); else addEventListener('load', idle, { once: true });
});

// NEXT_RUNTIME is a build-time constant on the server, so the Worker bundle leaves GSAP out (~43 KiB gzip); same guard as team.tsx.
export function loadGsap(): Promise<Gs> {
  return (loading ??= whenIdleAfterLoad().then(() => (!process.env.NEXT_RUNTIME ? Promise.all([import('gsap'), import('gsap/ScrollTrigger')]) : Promise.reject(new Error('GSAP is browser-only')))).then(([{ gsap }, { ScrollTrigger }]) => {
    gsap.registerPlugin(ScrollTrigger);
    // phones: the address bar sliding away while scrolling resizes the viewport; re-measuring
    // every trigger each time is a classic mobile stutter, and nothing here depends on it
    ScrollTrigger.config({ ignoreMobileResize: true });
    // home sections that skip layout until near (globals.css, content-visibility) hold only their
    // measured height; the first time each one renders, re-measure the triggers once (Process sits
    // below four of them). Later re-renders keep the remembered size, so they need nothing.
    const shown = new WeakSet<Element>();
    let wait = 0;
    document.addEventListener('contentvisibilityautostatechange', (e) => {
      if ((e as Event & { skipped?: boolean }).skipped || !(e.target instanceof Element) || shown.has(e.target)) return;
      shown.add(e.target);
      clearTimeout(wait);
      wait = window.setTimeout(() => ScrollTrigger.refresh(), 150);
    }, true);
    // a page opened at #section: pins made after load (the Cleave adds 80 % of a screen) push the
    // section down after the browser has jumped to it (it landed 720 px short on a laptop). Once the
    // refreshes settle, land again, unless the visitor has scrolled or typed since.
    const id = decodeURIComponent(location.hash.slice(1));
    if (id) {
      let moved = false, settle = 0;
      const stop = () => { moved = true; };
      for (const t of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(t, stop, { once: true, passive: true });
      const land = () => {
        clearTimeout(settle);
        settle = window.setTimeout(() => {
          const el = document.getElementById(id);
          if (moved || !el || Math.abs(el.getBoundingClientRect().top - 88) < 8) return;   // 88: scroll-margin-top
          const lenis = lenisStore.get();
          if (lenis) lenis.scrollTo(el, { immediate: true }); else el.scrollIntoView();   // both honour scroll-margin-top
        }, 250);
      };
      ScrollTrigger.addEventListener('refresh', land);
      setTimeout(() => ScrollTrigger.removeEventListener('refresh', land), 10_000);
    }
    return (ready = { gsap, ScrollTrigger });
  }));
}

/** Every component's setup used to run in one microtask chain when GSAP arrived: one long
 *  task that froze a budget phone for most of a second. Setups now queue and run one per
 *  task, in the same order (so pins and triggers are created top to bottom as before), and
 *  the browser can paint and answer taps between them. */
const queue: (() => void)[] = [];
let pumping = false;
const yieldTask = () => new Promise<void>((r) => {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (s?.yield) s.yield().then(r); else setTimeout(r, 0);
});
/** A pinned ScrollTrigger queues a full-page refresh for the next frame (requestAnimationFrame
 *  inside ScrollTrigger). With setups spread over tasks, each pin got its own refresh, and every
 *  one re-lays out the whole page (~1 s at 6× CPU). Frames requested while a setup runs are held
 *  and run once the queue is empty, one per frame; ScrollTrigger drops its own duplicates. */
const held: FrameRequestCallback[] = [];
function run(fn: () => void) {
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = (cb) => { held.push(cb); return 0; };
  try { fn(); } finally { window.requestAnimationFrame = raf; }
}
async function pump() {
  pumping = true;
  while (queue.length) { await yieldTask(); run(queue.shift()!); }
  pumping = false;
  const next = () => { const cb = held.shift(); if (cb) requestAnimationFrame((t) => { cb(t); next(); }); };
  next();                                                 // one held frame each, in order
}
/** Run fn in its own task, after the setups queued before it (one per task, never a long one). */
export function schedule(fn: () => void) {
  queue.push(fn);
  if (!pumping) pump();
}

/** Selector strings inside `setup` resolve within `scope`. A function returned from `setup`
 *  runs on revert. */
export function useGsap(
  setup: (g: Gs) => void | (() => void),
  { scope, dependencies = [] }: { scope?: RefObject<Element | null>; dependencies?: DependencyList } = {},
) {
  useEffect(() => {
    let ctx: ReturnType<typeof Gsap.context> | undefined;
    let live = true;
    loadGsap().then((g) => schedule(() => {
      if (live) ctx = g.gsap.context(() => setup(g), scope?.current ?? undefined);
    }));
    return () => { live = false; ctx?.revert(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- same contract as useGSAP's dependencies
  }, dependencies);
}
