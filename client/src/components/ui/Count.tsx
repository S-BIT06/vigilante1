import React, { useEffect, useRef, useState } from 'react';
import { animate, useReducedMotion } from 'framer-motion';

/** A number that counts up, or down, to its new value. */
export const Count: React.FC<{ value: number; show: (value: number) => string }> = ({ value, show }) => {
  const calm = useReducedMotion();
  const [now, setNow] = useState(0);
  const last = useRef(0);
  useEffect(() => {
    if (calm) return;
    const run = animate(last.current, value, {
      duration: 1.2,
      ease: [0.2, 0.8, 0.2, 1],
      onUpdate: (v) => {
        last.current = v;
        setNow(v);
      },
    });
    return () => run.stop();
  }, [value, calm]);
  return <>{show(calm ? value : now)}</>;
};
