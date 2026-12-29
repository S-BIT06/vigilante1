import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { recent } from '../lib/format';
import { NightScene } from '../components/dashboard/NightScene';
import { useDashboard, type DashboardData } from '../components/dashboard/useDashboard';
import { viewOf, type DashboardView, type FileRow } from '../components/dashboard/view';
import { Count } from '../components/ui/Count';
import { Rise } from '../components/ui/Rise';
import { StateMark } from '../components/ui/StateMark';
import { StatePanel } from '../components/ui/StatePanel';

/** Rows shown before the table is opened in full. */
const ROWS = 10;

const Actions: React.FC<{ view: DashboardView; hasRepository: boolean; onStop: () => Promise<void> }> = ({ view, hasRepository, onStop }) => {
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    setStopping(true);
    await onStop();
    setStopping(false);
  };
  const links =
    view.mode === 'run'
      ? [['Watch it live', view.liveLink]]
      : view.mode === 'done'
        ? [['Review the fixes', '/pull-requests'], ['Read the report', '/reports']]
        : hasRepository
          ? [['Start a shift', '/night-shifts/new'], ['Check a repository', '/prescan']]
          : [['Connect a repository', '/setup']];
  return (
    <div className="flex flex-wrap gap-3">
      {links.map(([text, to], i) => (
        <Link key={to} to={to} className={`btn ${i === 0 ? 'btn-gold' : 'btn-quiet'}`}>
          {text}
        </Link>
      ))}
      {view.stoppable.length > 0 && (
        <button type="button" className="btn btn-quiet" disabled={stopping} onClick={() => void stop()}>
          {view.stoppable.length > 1 ? 'Stop the shifts' : 'Stop the shift'}
        </button>
      )}
    </div>
  );
};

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
const Path: React.FC<{ path: string }> = ({ path }) => (
  <>
    {path.split(/(?<=[/.])/).map((part, i) => (
      <React.Fragment key={i}>
        {part}
        <wbr />
      </React.Fragment>
    ))}
  </>
);

const FilesTable: React.FC<{ files: FileRow[]; title: string }> = ({ files, title }) => {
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
                  <Path path={file.path} />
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

const Repositories: React.FC<{ data: DashboardData }> = ({ data: { repositories } }) => (
  <section className="min-w-0 flex-[999_1_600px]">
    <h2 className="font-title text-[22px] font-semibold">Your repositories</h2>
    <table className="table mt-4">
      <thead>
        <tr>
          <th scope="col">Repository</th>
          <th scope="col">Branch</th>
          <td />
        </tr>
      </thead>
      <tbody>
        {repositories.map(({ id, fullName, selectedBranch }) => (
          <tr key={id}>
            <th scope="row">
              <Path path={fullName} />
            </th>
            <td>{selectedBranch}</td>
            <td>
              <Link to={`/night-shifts/new?repoId=${id}`} className="link" aria-label={`Start a shift on ${fullName}`}>
                Start
              </Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    <Link to="/repositories" className="btn btn-quiet mt-4">
      Connect another repository
    </Link>
  </section>
);

const Meters: React.FC<{ meters: DashboardView['meters'] }> = ({ meters }) => (
  <section>
    <h2 className="font-title text-[22px] font-semibold">Limits</h2>
    {meters.map(({ label, value, of, show }) => (
      <div key={label} className="mt-4">
        <div className="mb-2 flex flex-wrap justify-between gap-x-3">
          <span>{label}</span>
          <strong className="font-semibold tabular-nums">
            <Count value={value} show={show} />
          </strong>
        </div>
        <div className="h-1.5 overflow-hidden bg-line">
          <div
            className="h-full origin-left bg-fill transition-transform duration-1000"
            style={{ transform: `scaleX(${of > 0 ? Math.min(1, value / of) : 0})` }}
          />
        </div>
      </div>
    ))}
  </section>
);

const Connections: React.FC<{ data: DashboardData }> = ({ data: { integrations, engine } }) => {
  const rows = [
    ['GitHub', integrations?.github?.connected, '/repositories'],
    ['SonarQube Cloud', integrations?.sonarqube?.connected, '/repositories'],
    ['Your server', engine?.postgresConnected, '/settings'],
  ] as const;
  return (
    <section>
      <h2 className="font-title text-[22px] font-semibold">Connections</h2>
      <ul className="mt-3">
        {rows.map(([name, ready, to]) => (
          <li key={name} className="flex items-center justify-between gap-3 py-1.5">
            <span>{name}</span>
            {ready ? (
              <span className="text-soft">Connected</span>
            ) : (
              <Link to={to} className="link">
                Set up
              </Link>
            )}
          </li>
        ))}
      </ul>
      {engine && !engine.postgresConnected && engine.note && <p className="mt-3 text-sm text-soft">{engine.note}</p>}
    </section>
  );
};

const Events: React.FC<{ data: DashboardData }> = ({ data: { nights } }) => {
  const events = nights
    .flatMap((night) => night.events)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);
  if (events.length === 0) return null;
  return (
    <section>
      <h2 className="font-title text-[22px] font-semibold">What happened</h2>
      <ol className="mt-4 space-y-3">
        {events.map(({ id, title, createdAt }) => (
          <li key={id} className="arrive grid grid-cols-[80px_1fr] gap-3 [overflow-wrap:anywhere]">
            <time dateTime={createdAt} className="tabular-nums text-soft">
              {recent(createdAt)}
            </time>
            <span className="font-medium">{title}</span>
          </li>
        ))}
      </ol>
    </section>
  );
};

export const DashboardPage: React.FC = () => {
  const { refreshSession } = useAuth();
  const { data, error, changes, refresh } = useDashboard();
  const [stopError, setStopError] = useState<string | null>(null);

  if (!data) {
    return (
      <div className="page">
        <StatePanel loading={!error} error={error} onRetry={() => void refresh()} />
      </div>
    );
  }

  const view = viewOf(data, changes);
  const stop = async () => {
    setStopError(null);
    try {
      await Promise.all(view.stoppable.map((id) => apiRequest(`/api/shifts/${id}/stop-safely`, { method: 'POST', body: '{}' })));
      await Promise.all([refresh(), refreshSession()]);
    } catch (err) {
      setStopError(err instanceof Error ? err.message : 'The shift could not be stopped.');
    }
  };
  // Only what the picture needs, so it is not redrawn for anything else
  const files = view.files.map(({ id, path, state, tries, what, code }) => ({ id, path, state, tries, what, code }));

  return (
    <div className="page !pt-[18px]">
      <h1 className="page-title">
        <Rise text={view.title} />
      </h1>
      <div className="relative z-10 mb-5 mt-3 flex flex-wrap items-center justify-between gap-x-12 gap-y-3">
        <p className="max-w-[86ch] flex-[1_1_420px] text-[17px] text-soft sm:text-[19px]">{view.text}</p>
        <Actions view={view} hasRepository={data.repositories.length > 0} onStop={stop} />
      </div>
      {(stopError || error) && (
        <p role="alert" className="mb-4 rounded border border-need px-4 py-3 text-need">
          {stopError ?? `This may be out of date: ${error}`}
        </p>
      )}
      <NightScene
        label={`A picture of the shift: ${view.title}. ${view.text}`}
        mode={view.mode}
        files={files}
        repositories={data.repositories.map(({ id, fullName }) => ({
          id,
          name: fullName.split('/').pop() ?? fullName,
          ready: Boolean(data.integrations?.github?.connected && data.integrations.sonarqube?.connected),
        }))}
      />
      <div className="mt-6 flex flex-wrap items-start gap-x-14 gap-y-11">
        {view.mode !== 'idle' ? (
          <FilesTable files={view.files} title={view.mode === 'run' ? "Tonight's files" : "The last shift's files"} />
        ) : (
          data.repositories.length > 0 && <Repositories data={data} />
        )}
        <aside className="surface grid min-w-0 flex-[1_1_300px] gap-9 px-7 pb-8 pt-6">
          {view.mode === 'idle' ? <Connections data={data} /> : <Meters meters={view.meters} />}
          <Events data={data} />
        </aside>
      </div>
    </div>
  );
};
