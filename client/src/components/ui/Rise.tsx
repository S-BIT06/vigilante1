import React, { useRef } from 'react';

/** A headline whose words rise in. When it changes, only the words that are new rise again. */
export const Rise: React.FC<{ text: string }> = ({ text }) => {
  const shown = useRef<string[]>([]);
  const turn = useRef(0);
  const words = text.split(' ');
  const before = useRef<{ text: string; words: string[] }>({ text: '', words: [] });
  if (before.current.text !== text) {
    shown.current = before.current.words;
    before.current = { text, words };
    turn.current += 1;
  }
  const sameLength = shown.current.length === words.length;
  return (
    <>
      {words.map((word, i) => {
        const stays = sameLength && shown.current[i] === word;
        return (
          <React.Fragment key={stays ? `${i}-${word}` : `${i}-${word}-${turn.current}`}>
            <span className="rise">
              <span style={{ '--n': sameLength ? 0 : i } as React.CSSProperties}>{word}</span>
            </span>{' '}
          </React.Fragment>
        );
      })}
    </>
  );
};
