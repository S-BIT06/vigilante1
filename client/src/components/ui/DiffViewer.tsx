import React, { useMemo, useState } from 'react';

interface DiffViewerProps {
  diffText: string;
  filePath: string;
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

export const DiffViewer: React.FC<DiffViewerProps> = ({ diffText, filePath }) => {
  const [mode, setMode] = useState<'unified' | 'split'>('unified');
  const parsed = useMemo(() => parseUnifiedDiff(diffText || ''), [diffText]);

  if (!diffText) {
    return (
      <div className="surface p-4 tabular-nums text-xs text-soft">
        No patch generated for {filePath}.
      </div>
    );
  }

  return (
    <div className="surface overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel px-4 py-2.5">
        <span className="tabular-nums text-xs text-ink">{filePath}</span>
        <div className="flex items-center gap-1" role="group" aria-label="Diff view mode">
          <button
            type="button"
            onClick={() => setMode('unified')}
            aria-pressed={mode === 'unified'}
            className={`px-2.5 py-1 tabular-nums text-xs   ${
              mode === 'unified'
                ? 'border border-fill bg-fill/15 text-gold'
                : 'border border-line text-soft hover:text-ink'
            }`}
          >
            Unified
          </button>
          <button
            type="button"
            onClick={() => setMode('split')}
            aria-pressed={mode === 'split'}
            className={`px-2.5 py-1 tabular-nums text-xs   ${
              mode === 'split'
                ? 'border border-fill bg-fill/15 text-gold'
                : 'border border-line text-soft hover:text-ink'
            }`}
          >
            Side-by-side
          </button>
        </div>
      </div>

      {mode === 'unified' ? (
        <div className="overflow-x-auto tabular-nums text-xs leading-6">
          {parsed.map((line, i) => {
            const bg =
              line.type === 'add'
                ? 'bg-fill/10 text-gold'
                : line.type === 'del'
                ? 'bg-need/10 text-need'
                : line.type === 'hunk'
                ? 'bg-panel text-soft'
                : line.type === 'header'
                ? 'text-soft'
                : 'text-ink';
            const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
            return (
              <div key={i} className={`flex whitespace-pre px-3 ${bg}`}>
                <span className="w-10 shrink-0 select-none text-right pr-2 text-soft">
                  {line.oldNum ?? ''}
                </span>
                <span className="w-10 shrink-0 select-none text-right pr-3 text-soft">
                  {line.newNum ?? ''}
                </span>
                <span className="w-4 shrink-0 select-none">{sign}</span>
                <span>{line.text}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 overflow-x-auto tabular-nums text-xs leading-6 md:grid-cols-2">
          <div className="border-b border-line md:border-b-0 md:border-r">
            {parsed
              .filter((l) => l.type !== 'add')
              .map((line, i) => (
                <div
                  key={i}
                  className={`flex whitespace-pre px-3 ${
                    line.type === 'del'
                      ? 'bg-need/10 text-need'
                      : line.type === 'hunk'
                      ? 'bg-panel text-soft'
                      : 'text-soft'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none pr-3 text-right opacity-50">
                    {line.oldNum ?? ''}
                  </span>
                  <span>{line.text}</span>
                </div>
              ))}
          </div>
          <div>
            {parsed
              .filter((l) => l.type !== 'del')
              .map((line, i) => (
                <div
                  key={i}
                  className={`flex whitespace-pre px-3 ${
                    line.type === 'add'
                      ? 'bg-fill/10 text-gold'
                      : line.type === 'hunk'
                      ? 'bg-panel text-soft'
                      : 'text-ink'
                  }`}
                >
                  <span className="w-10 shrink-0 select-none pr-3 text-right opacity-50">
                    {line.newNum ?? ''}
                  </span>
                  <span>{line.text}</span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
};
