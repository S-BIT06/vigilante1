import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StateMark } from '../ui/StateMark';
import type { FileRow } from './view';

/** Rows shown before the table is opened in full. */
const ROWS = 10;

const RowLink: React.FC<{ file: FileRow }> = ({ file: { path, link } }) => {
  if (!link) return null;
  const name = `${link.text}: ${path}`;
  return link.outside ? (
    <a href={link.to} target="_blank" rel="noreferrer" className="link" aria-label={name}>
      {link.text}
    </a>
  ) : (
    <Link to={link.to} className="link" aria-label={name}>
      {link.text}
    </Link>
  );
};

/** A path may break after a slash or a dot, not in the middle of a word. */
export const Path: React.FC<{ path: string }> = ({ path }) => (
  <>
    {path.split(/(?<=[/.])/).map((part, i) => (
      <React.Fragment key={i}>
        {part}
        <wbr />
      </React.Fragment>
    ))}
  </>
);

export const FilesTable: React.FC<{ files: FileRow[]; title: string }> = ({ files, title }) => {
  const [all, setAll] = useState(false);
  const body = useRef<HTMLTableSectionElement>(null);
  const states = useRef(new Map<string, string>());

  // Light runs over a row whose file got further
  useEffect(() => {
    for (const { id, state } of files) {
      const before = states.current.get(id);
      states.current.set(id, state);
      if (!before || before === state || matchMedia('(prefers-reduced-motion: reduce)').matches) continue;
      body.current
        ?.querySelector(`[data-id="${CSS.escape(id)}"]`)
        ?.animate([{ backgroundPosition: '-260% 0' }, { backgroundPosition: '360% 0' }], { duration: 1100, easing: 'cubic-bezier(.3,.1,.3,1)' });
    }
  }, [files]);

  const shown = all ? files : files.slice(0, ROWS);
  return (
    <section className="min-w-0 flex-[999_1_600px]">
      <h2 className="font-title text-[22px] font-semibold">{title}</h2>
      {files.length === 0 ? (
        <p className="mt-4 text-soft">The first files appear here as soon as the server has looked through the repository.</p>
      ) : (
        <table className="table mt-4">
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col" className="wide-only">
                What it is about
              </th>
              <th scope="col">State</th>
              <td />
            </tr>
          </thead>
          <tbody ref={body}>
            {shown.map((file) => (
              <tr key={file.id} data-id={file.id}>
                <th scope="row">
                  {file.steps ? (
                    <Link to={file.steps} className="hover:text-gold hover:underline">
                      <Path path={file.path} />
                    </Link>
                  ) : (
                    <Path path={file.path} />
                  )}
                </th>
                <td className="wide-only">{file.note}</td>
                <td>
                  <StateMark state={file.state} label={file.label} />
                </td>
                <td>
                  <RowLink file={file} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {files.length > ROWS && (
        <button type="button" className="btn btn-quiet mt-4" onClick={() => setAll(!all)}>
          {all ? 'Show fewer files' : `Show all ${files.length} files`}
        </button>
      )}
    </section>
  );
};
