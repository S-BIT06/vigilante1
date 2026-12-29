import React, { useCallback, useEffect, useRef, useState } from 'react';

export const INTRO_SEEN_KEY = 'vigilante_intro_seen_v2';

const FADE_MS = 320;
/** The film is 5.3 seconds. Past this, something is stuck and the page must not wait for it. */
const GIVE_UP_MS = 9000;

const prefersCalm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const rememberSeen = () => {
  try {
    window.localStorage.setItem(INTRO_SEEN_KEY, '1');
  } catch {
    // Private windows can refuse storage: the intro then plays again next time
  }
};

/** The owl wakes, turns into the logo and hoots. It plays once, on the first visit, over the start page. */
export const OwlIntroOverlay: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const finished = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const [silenced, setSilenced] = useState(false);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    rememberSeen();
    setLeaving(true);
    window.setTimeout(onDone, FADE_MS);
  }, [onDone]);

  const skip = useCallback(() => {
    videoRef.current?.pause();
    finish();
  }, [finish]);

  const soundOn = useCallback(() => {
    if (videoRef.current) videoRef.current.muted = false;
    setSilenced(false);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    skipRef.current?.focus();
    // Browsers often refuse sound before the first click, so fall back to a silent start with a button for the sound
    void video?.play()?.catch(() => {
      if (finished.current) return;
      video.muted = true;
      setSilenced(true);
      void video.play()?.catch(finish);
    });
    const giveUp = window.setTimeout(finish, GIVE_UP_MS);
    return () => window.clearTimeout(giveUp);
  }, [finish]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      skip();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [skip]);

  const onTimeUpdate = () => {
    const video = videoRef.current;
    // Fade out over the last moments of the film, so that the page appears without a pause
    if (video && video.duration > 1 && video.currentTime >= video.duration - FADE_MS / 1000) finish();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vigilante intro"
      style={{ colorScheme: 'dark' }}
      onClick={silenced ? soundOn : undefined}
      className={`fixed inset-0 z-50 grid place-items-center bg-black text-ink transition-[opacity,scale] duration-300 ease-out ${
        leaving ? 'pointer-events-none scale-[1.03] opacity-0' : 'opacity-100'
      }`}
    >
      <video
        ref={videoRef}
        src="/assets/vigilante-intro.mp4"
        playsInline
        preload="auto"
        onTimeUpdate={onTimeUpdate}
        onEnded={finish}
        onError={finish}
        className="h-full w-full max-w-[1280px] object-contain"
      />
      <div className="fixed bottom-6 right-6 flex gap-3">
        {silenced && (
          <button type="button" onClick={soundOn} className="btn btn-quiet">
            Turn sound on
          </button>
        )}
        <button
          ref={skipRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            skip();
          }}
          className="btn btn-quiet"
        >
          Skip intro
        </button>
      </div>
    </div>
  );
};

export function shouldPlayIntro(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(INTRO_SEEN_KEY) === '1') return false;
    if (!prefersCalm()) return true;
    rememberSeen();
    return false;
  } catch {
    return false;
  }
}
