import React, { useEffect, useRef } from 'react';
import './night.css';
import { Scene, type SceneInput } from './scene';

const CHECKS = [
  {
    part: 'tests',
    label: 'Build and tests',
    icon: 'M12 5h10M14 5v9L6.5 26.5A2 2 0 0 0 8.3 29.5h17.4a2 2 0 0 0 1.8-3L20 14V5M10.5 21h13',
  },
  {
    part: 'sonar',
    label: 'SonarQube check',
    icon: 'M17 4l11 4v8c0 7-4.5 11.5-11 14C10.5 27.5 6 23 6 16V8ZM12 16.5l3.7 3.7L22.5 13',
  },
];

/** The moving picture of a night. It only repeats what the page around it says, so `label` is all a screen reader needs. */
export const NightScene: React.FC<SceneInput & { label: string }> = ({ label, mode, files, repositories }) => {
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);

  useEffect(() => {
    // Test environments have no geometry to draw with
    if (typeof DOMMatrix === 'undefined') return;
    scene.current = new Scene(root.current!);
    return () => {
      scene.current?.destroy();
      scene.current = null;
    };
  }, []);

  // The page asks the server again and again, and most answers say nothing new
  const input = JSON.stringify({ mode, files, repositories });
  useEffect(() => {
    scene.current?.show(JSON.parse(input) as SceneInput);
  }, [input]);

  return (
    <div ref={root} className="night" role="img" aria-label={label}>
      <div className="layer below" data-part="below">
        <canvas data-part="ground" />
        <canvas data-part="far" />
        <div className="wall" data-part="wallLeft" />
        <div className="wall" data-part="wallRight" />
        <div className="flank" data-part="flankLeft" />
        <div className="flank" data-part="flankRight" />
        <div className="front" data-part="front">
          <i />
          <i />
          <i />
          <u />
        </div>
        <div className="hub" data-part="hub">
          <p>
            <strong>Server</strong>
            <span data-part="hubFile" />
            <em data-part="say" />
          </p>
          <div className="lines" data-part="hubLines" />
        </div>
      </div>
      <div className="layer surface-layer" data-part="surface">
        <div className="world" data-part="world">
          <canvas className="wires" data-part="wires" />
          <div className="head" data-part="waitingHead" />
          <div className="head" data-part="draftsHead" />
          {CHECKS.map((check) => (
            <div key={check.part} className="stage" data-part={check.part}>
              <svg width="34" height="34" viewBox="0 0 34 34" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d={check.icon} />
              </svg>
              <p>
                {check.label}
                <small data-part={`${check.part}Text`} />
              </p>
            </div>
          ))}
          <p className="hint" data-part="hint" />
        </div>
      </div>
    </div>
  );
};
