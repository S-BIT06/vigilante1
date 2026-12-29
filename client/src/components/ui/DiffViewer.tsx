import React, { useMemo } from 'react';

interface DiffViewerProps {
  diffText: string;
}

interface ParsedLine {
  type: 'header' | 'hunk' | 'add' | 'del' | 'context';
  text: string;
  oldNum: number | null;
  newNum: number | null;
}

function parseUnifiedDiff(diffText: string): ParsedLine[] {
  const lines = diffText.split(/\r?\n/);
  const out: ParsedLine[] = [];
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('Index:') || line.startsWith('===')) {
      out.push({ type: 'header', text: line, oldNum: null, newNum: null });
      continue;
    }
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      out.push({ type: 'hunk', text: line, oldNum: null, newNum: null });
      continue;
    }
    if (line.startsWith('+')) {
      out.push({ type: 'add', text: line.slice(1), oldNum: null, newNum: newLine++ });
    } else if (line.startsWith('-')) {
      out.push({ type: 'del', text: line.slice(1), oldNum: oldLine++, newNum: null });
    } else {
      out.push({
        type: 'context',
        text: line.startsWith(' ') ? line.slice(1) : line,
        oldNum: oldLine > 0 ? oldLine++ : null,
        newNum: newLine > 0 ? newLine++ : null,
      });
    }
  }
  return out;
}

/** One change of a file, with its line numbers. */
export const DiffViewer: React.FC<DiffViewerProps> = ({ diffText }) => {
  const lines = useMemo(() => parseUnifiedDiff(diffText).filter(({ type }) => type !== 'header'), [diffText]);
  return (
    <div className="overflow-x-auto rounded border border-line font-mono text-sm leading-7">
      <div className="min-w-max py-2">
        {lines.map(({ type, text, oldNum, newNum }, i) =>
          type === 'hunk' ? (
            i > 0 && <div key={i} className="my-2 border-t border-line" />
          ) : (
            <div
              key={i}
              className={`grid grid-cols-[3.2rem_3.2rem_1.6rem_1fr] whitespace-pre pr-4 ${
                type === 'add' ? 'bg-fill/20 text-gold' : type === 'del' ? 'bg-need/10 text-need' : 'text-soft'
              }`}
            >
              <span className="select-none pr-3 text-right text-soft">{oldNum}</span>
              <span className="select-none pr-3 text-right text-soft">{newNum}</span>
              <span className="select-none">{type === 'add' ? '+' : type === 'del' ? '-' : ''}</span>
              <span>{text}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
};
