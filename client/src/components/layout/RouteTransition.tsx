import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

interface RouteTransitionProps {
  children: React.ReactNode;
}

const scrollCache = new Map<string, number>();

function routeSectorLabel(pathname: string): string {
  if (pathname === '/') return 'SECTOR // ENTRY STAGE';
  const clean = pathname.replace(/^\//, '').split('/')[0] || 'CORE';
  return `SECTOR // ${clean.replace(/-/g, ' ').toUpperCase()}`;
}

/**
 * Shared techfest.org-inspired 3D Portal Warp Route Transition:
 * - Covers every route change including browser back/forward (POP).
 * - Triggers 3D WebGL camera warp burst (`vigilante:warp`) + chamfered obsidian/gold
 *   geometric aperture blades sweeping over 480ms.
 * - Never delays route mounting or parallel API fetches.
 * - Preserves scroll position on POP and restores keyboard focus to #main-content.
 * - Collapses cleanly to a fast fade when prefers-reduced-motion is active.
 */
export const RouteTransition: React.FC<RouteTransitionProps> = ({ children }) => {
  const location = useLocation();
  const navType = useNavigationType();
  const prefersReducedMotion = useReducedMotion();
  const [warping, setWarping] = useState(false);
  const [sectorLabel, setSectorLabel] = useState(() => routeSectorLabel(location.pathname));
  const prevKeyRef = useRef<string>(location.key || location.pathname);

  useEffect(() => {
    const prevKey = prevKeyRef.current;
    const nextKey = location.key || location.pathname;

    if (prevKey !== nextKey) {
      scrollCache.set(prevKey, window.scrollY);
      prevKeyRef.current = nextKey;
      setSectorLabel(routeSectorLabel(location.pathname));

      if (navType === 'POP') {
        const saved = scrollCache.get(nextKey) ?? 0;
        window.scrollTo({ top: saved, behavior: 'auto' });
      } else if (!location.hash) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }

      const mainEl = document.getElementById('main-content');
      if (mainEl) {
        mainEl.focus({ preventScroll: true });
      }

      if (!prefersReducedMotion) {
        window.dispatchEvent(new CustomEvent('vigilante:warp'));
        setWarping(true);
        const timer = window.setTimeout(() => setWarping(false), 300);
        return () => window.clearTimeout(timer);
      }
    }
    return undefined;
  }, [location.key, location.pathname, location.hash, navType, prefersReducedMotion]);

  return (
    <div className="relative min-h-screen" style={{ perspective: '1200px' }}>
      {/* Shared 300ms silky geometric gold-aperture warp glide */}
      <AnimatePresence>
        {warping && !prefersReducedMotion && (
          <motion.div
            key={`portal-${location.pathname}-${location.key}`}
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center overflow-hidden"
          >
            {/* Subtle obsidian vignette instead of heavy blackout shutters */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: [0, 0.42, 0] }}
              transition={{ duration: 0.3, times: [0, 0.4, 1], ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-0 bg-[#000000]/75 backdrop-blur-[2px]"
            />

            {/* Traveling golden horizon sweep line */}
            <motion.div
              initial={{ scaleX: 0.1, opacity: 0 }}
              animate={{ scaleX: [0.1, 1.05, 1.2], opacity: [0, 0.85, 0] }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-x-0 h-[1px] bg-gradient-to-r from-transparent via-[#FFD07B] to-transparent"
            />

            {/* Center < > Reticle & Sector HUD */}
            <motion.div
              initial={{ scale: 0.88, opacity: 0 }}
              animate={{ scale: [0.88, 1, 1.08], opacity: [0, 1, 0] }}
              transition={{ duration: 0.3, times: [0, 0.45, 1], ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex flex-col items-center gap-2 border border-[#D4A24C]/65 bg-[#09090B]/92 px-5 py-2.5 backdrop-blur-md"
              style={{
                clipPath:
                  'polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px)',
              }}
            >
              <span className="font-mono-tabular text-[11px] uppercase tracking-[0.26em] text-[#FFD07B]">
                &lt; {sectorLabel} &gt;
              </span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Incoming route glides forward smoothly along Z-depth without blocking mount/fetches */}
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={location.pathname}
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.985, y: 8 }
          }
          animate={
            prefersReducedMotion
              ? { opacity: 1 }
              : { opacity: 1, scale: 1, y: 0 }
          }
          exit={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 1.01, y: -6 }
          }
          transition={
            prefersReducedMotion
              ? { duration: 0.12 }
              : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }
          }
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
};
