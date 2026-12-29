import React, { useMemo } from 'react';
import { evaluatePasswordStrength } from '../../lib/passwordStrength';

interface OwlPasswordMeterProps {
  password: string;
  userInputs?: string[];
}

const HEAD = 'M16 8L128 60L240 8L228 88L244 142L204 210L128 250L52 210L12 142L28 88Z';
const FACE = 'M32 102L115 138L105 168L74 180L42 152ZM224 102L141 138L151 168L182 180L214 152Z';

/** The owl's head, filled from below as the password gets stronger. */
const OwlGauge: React.FC<{ progress: number; color: string; animate: boolean }> = ({ progress, color, animate }) => {
  const height = progress * 242;
  return (
    <svg viewBox="0 0 256 256" className="h-28 w-28" aria-hidden="true">
      <clipPath id="owl-gauge">
        <path d={HEAD} />
      </clipPath>
      <path d={HEAD} fill="var(--line)" />
      <rect
        data-testid="owl-clipped-fill"
        clipPath="url(#owl-gauge)"
        x="0"
        width="256"
        y={250 - height}
        height={height}
        fill={color}
        style={{ transition: animate ? 'y 320ms, height 320ms, fill 260ms' : 'none' }}
      />
      <path d={FACE} fill="var(--panel)" />
      <circle cx="82" cy="146" r="13" fill={progress > 0 ? color : 'var(--soft)'} />
      <circle cx="174" cy="146" r="13" fill={progress > 0 ? color : 'var(--soft)'} />
    </svg>
  );
};

/**
 * Displays the supplied Vigilante owl SVG surrounded by a circular progress ring.
 * Both the ring and the clipped interior of the owl fill synchronously as the
 * password strength increases (Weak = red 1/3, Not bad = amber 2/3, Strong = gold 3/3).
 * Never logs or transmits the password.
 */
export const OwlPasswordMeter: React.FC<OwlPasswordMeterProps> = ({
  password,
  userInputs = [],
}) => {
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const strength = useMemo(
    () => evaluatePasswordStrength(password, userInputs),
    [password, userInputs],
  );

  const size = 168;
  const strokeWidth = 5;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - strength.progress);

  return (
    <div
      className="surface flex flex-col items-center gap-3 p-4 sm:flex-row sm:items-center sm:gap-5"
      aria-live="polite"
    >
      <div className="relative flex h-[168px] w-[168px] shrink-0 items-center justify-center">
        {/* Outer circular strength meter */}
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="absolute inset-0 -rotate-90"
          aria-hidden="true"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--line)"
            strokeWidth={strokeWidth}
          />
          <circle
            data-testid="password-ring-progress"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strength.color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            style={{
              transition: reducedMotion
                ? 'none'
                : 'stroke-dashoffset 320ms cubic-bezier(0.22, 1, 0.36, 1), stroke 260ms ease',
            }}
          />
        </svg>

        {/* Inner Owl SVG clipped to logo outline */}
        <div className="relative z-10 flex items-center justify-center p-4">
          <OwlGauge progress={strength.progress} color={strength.color} animate={!reducedMotion} />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-1.5 text-center sm:text-left">
        <div className="flex items-center justify-center gap-2 sm:justify-start">
          <span className="text-xs tabular-nums text-soft">
            Strength
          </span>
          <span
            data-testid="password-strength-label"
            className="text-xs tabular-nums font-semibold"
            style={{ color: strength.level === 'empty' ? 'var(--soft)' : strength.color }}
          >
            {strength.label}
          </span>
        </div>

        {/* Minimal 3-segment calibration bar */}
        <div className="flex gap-1.5" aria-hidden="true">
          {[1 / 3, 2 / 3, 1].map((threshold, idx) => {
            const active = strength.progress >= threshold - 0.01;
            return (
              <span
                key={idx}
                className="h-1 flex-1 transition-colors duration-200"
                style={{
                  backgroundColor: active ? strength.color : 'var(--line)',
                }}
              />
            );
          })}
        </div>

        <p className="text-xs leading-relaxed text-soft">{strength.tip}</p>
      </div>
    </div>
  );
};
