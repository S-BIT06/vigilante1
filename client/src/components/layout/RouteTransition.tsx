import React, { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';

const scrollCache = new Map<string, number>();

/** Brings a new page in with a short rise, keeps the scroll place on back and forward, and moves the keyboard focus along. */
export const RouteTransition: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const navType = useNavigationType();
  const calm = useReducedMotion();
  const previous = useRef(location.key);

  useEffect(() => {
    if (previous.current === location.key) return;
    scrollCache.set(previous.current, window.scrollY);
    previous.current = location.key;
    if (navType === 'POP') {
      window.scrollTo({ top: scrollCache.get(location.key) ?? 0 });
    } else if (!location.hash) {
      window.scrollTo({ top: 0 });
    }
    document.getElementById('main-content')?.focus({ preventScroll: true });
  }, [location.key, location.hash, navType]);

  return (
    <motion.div
      key={location.pathname}
      initial={calm ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
    >
      {children}
    </motion.div>
  );
};
