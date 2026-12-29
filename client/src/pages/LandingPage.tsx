import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { OwlLogo } from '../components/brand/OwlLogo';
import { DemoNight } from '../components/dashboard/DemoNight';
import { Rise } from '../components/ui/Rise';

const STEPS = [
  ['Connect', 'Link your GitHub account and SonarQube Cloud, and pick a JavaScript or TypeScript repository.'],
  ['Check', 'See which files can be fixed, and whether anything is in the way, before anything is changed.'],
  ['Sleep', 'Start a shift and turn off your PC. The work happens on your server, and goes on after a restart.'],
  ['Review', 'Read one small draft pull request per file in the morning, and merge the ones you like.'],
];

const PROMISES = [
  ['It never merges', 'Every fix waits as a draft pull request on GitHub until you decide.'],
  ['It keeps to your rules', 'Only the SonarQube rules you allow are fixed, and never in files you exclude.'],
  ['It changes one file at a time', 'A pull request holds the fix of a single file. After two failed tries, the file is left for you.'],
  ['It checks its work', 'The project must build, its tests must pass, and SonarQube must confirm that the issue is gone.'],
  ['It keeps your keys to itself', 'Keys are stored encrypted, and your tests never get to see them.'],
  ['It stops at your limits', 'You set the hours, the model cost and the number of open pull requests for each shift.'],
];

const QUESTIONS = [
  ['Does Vigilante merge pull requests by itself?', 'No. It opens draft pull requests, and only you merge them on GitHub.'],
  [
    'What happens if I close the browser or turn off my PC?',
    'The shift goes on. It runs on your server, which saves every step. If the server restarts, it carries on where it was.',
  ],
  [
    'What if a file has no tests?',
    'It is fixed too, as long as the project still builds and passes the SonarQube check. The pull request says clearly that no test covers the change.',
  ],
  [
    'Can I work on more than one repository?',
    'Yes. Connect as many as you like. Each one has its own rules and excluded files, and at most 10 open pull requests.',
  ],
];

export const LandingPage: React.FC = () => (
  <div className="page !pt-6">
    <h1 className="page-title max-w-[17ch] !text-[clamp(38px,6vw,84px)]">
      <Rise text="Clock out with tech debt. Wake up to clean PRs." />
    </h1>
    <div className="relative z-10 mb-8 mt-5 flex flex-wrap items-center justify-between gap-x-12 gap-y-5">
      <p className="max-w-[60ch] flex-[1_1_420px] text-[19px] text-soft">
        Vigilante fixes small SonarQube issues in your JavaScript and TypeScript code overnight, tests every fix, and has the pull
        requests ready in the morning.
      </p>
      <Link to="/signup" className="btn btn-gold !min-h-[52px] !px-7 !text-lg">
        Get started
      </Link>
    </div>
    <DemoNight />

    <section id="how-it-works" className="scroll-mt-24 pt-24">
      <h2 className="font-wide text-[34px] leading-tight">How a night goes</h2>
      <ol className="mt-8 grid gap-x-12 gap-y-9 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="border-t-[3px] border-fill pt-4">
            <h3 className="font-title text-[22px] font-semibold">
              {i + 1}. {title}
            </h3>
            <p className="mt-2 text-soft">{text}</p>
          </li>
        ))}
      </ol>
    </section>

    <section id="safety" className="scroll-mt-24 pt-24">
      <div className="grid gap-x-16 gap-y-8 lg:grid-cols-[1fr_2.2fr]">
        <div>
          <h2 className="font-wide text-[34px] leading-tight">What you can rely on</h2>
          <OwlLogo part="wings" className="mt-8 w-full max-w-[300px]" />
        </div>
        <dl className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
          {PROMISES.map(([title, text]) => (
            <div key={title}>
              <dt className="font-title text-[20px] font-semibold">{title}</dt>
              <dd className="mt-1.5 text-soft">{text}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>

    <section id="faq" className="scroll-mt-24 pt-24">
      <h2 className="font-wide text-[34px] leading-tight">Questions</h2>
      <div className="mt-6 max-w-[940px]">
        {QUESTIONS.map(([question, answer]) => (
          <details key={question} className="group border-b border-line">
            <summary className="flex list-none items-center justify-between gap-6 py-5 text-lg font-semibold [&::-webkit-details-marker]:hidden">
              {question}
              <ChevronDown aria-hidden="true" className="h-5 w-5 shrink-0 text-gold transition-transform group-open:rotate-180" />
            </summary>
            <p className="max-w-[75ch] pb-6 text-soft">{answer}</p>
          </details>
        ))}
      </div>
    </section>
  </div>
);
