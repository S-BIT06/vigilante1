import React, { useEffect, useRef, useState } from 'react';

export const INTRO_SEEN_KEY = 'vigilante_intro_seen_v1';

interface OwlIntroOverlayProps {
  onDone: () => void;
}

/**
 * Plays the concise Eon-circuit owl intro animation once on the user's first browser visit.
 * Renders over the already-mounted landing page and cross-dissolves smoothly into the hero stage.
 * Never shows a "Replay intro" control anywhere in the app.
 */
export const OwlIntroOverlay: React.FC<OwlIntroOverlayProps> = ({ onDone }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const skipButtonRef = useRef<HTMLButtonElement | null>(null);
  const hasFinishedRef = useRef(false);
  const [fadingOut, setFadingOut] = useState(false);

  const finishIntro = () => {
    if (hasFinishedRef.current) return;
    hasFinishedRef.current = true;
    try {
      window.localStorage.setItem(INTRO_SEEN_KEY, '1');
    } catch {
      // Ignore storage quota errors
    }
    setFadingOut(true);
    window.setTimeout(() => {
      onDone();
    }, 320);
  };

  useEffect(() => {
    // Check reduced motion preference immediately
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      hasFinishedRef.current = true;
      try {
        window.localStorage.setItem(INTRO_SEEN_KEY, '1');
      } catch {
        // Ignore
      }
      onDone();
      return;
    }

    skipButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finishIntro();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Safety fallback in case video playback stalls in headless/restricted environments
    const safetyTimer = window.setTimeout(() => {
      finishIntro();
    }, 4200);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(safetyTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTimeUpdate = () => {
    const vid = videoRef.current;
    if (!vid || !Number.isFinite(vid.duration) || vid.duration <= 0.6) return;
    // Begin soft golden dissolve right before the final frame ends for a seamless handoff
    if (vid.currentTime >= vid.duration - 0.3) {
      finishIntro();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vigilante Brand Introduction"
      style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-[#000000] transition-all duration-300 ${
        fadingOut ? 'pointer-events-none scale-[1.035] opacity-0 blur-[2px]' : 'scale-100 opacity-100'
      }`}
    >
      {/* Expanding amber veil synchronizes the dissolve into the landing hero halo */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ${
          fadingOut ? 'opacity-100' : 'opacity-25'
        }`}
        style={{
          background:
            'radial-gradient(circle at center, rgba(212, 162, 76, 0.24) 0%, rgba(17, 17, 19, 0.35) 38%, rgba(0, 0, 0, 0.96) 72%)',
        }}
      />

      <video
        ref={videoRef}
        src="/assets/vigilante-intro.mp4"
        autoPlay
        muted
        playsInline
        preload="auto"
        onTimeUpdate={handleTimeUpdate}
        onEnded={finishIntro}
        onError={finishIntro}
        className="relative z-[1] h-full w-full max-w-5xl object-contain transition-transform duration-300"
      />

      <button
        ref={skipButtonRef}
        type="button"
        onClick={finishIntro}
        className="chamfer-sm obsidian-btn fixed bottom-6 right-6 z-10 px-4 py-2 text-xs font-mono-tabular uppercase tracking-[0.18em] text-[#F5F2EB] hover:text-[#FFD07B]"
      >
        Skip intro <span className="ml-2 text-[#8F703B]">[ESC]</span>
      </button>
    </div>
  );
};

export function shouldPlayIntro(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(INTRO_SEEN_KEY) === '1') {
      return false;
    }
    if (
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      window.localStorage.setItem(INTRO_SEEN_KEY, '1');
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
