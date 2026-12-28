# Vigilante engine

The engine fixes safe SonarQube issues in JavaScript and TypeScript repositories overnight, checks every fix, and opens a draft pull request for a person to review. It can be stopped at any moment, by a crash or a power cut, and goes on where it was.

Built by team codeforge for the WeMakeDevs × Sonar × Future AGI Night Shift Hackathon 2026, and developed further here. The [app](../README.md) in this repository starts its shifts and shows their results. How it works in detail is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## How a shift works

1. **Control** reads the open issues from SonarQube Cloud, keeps the safe ones and makes one task per file.
2. **A worker** claims a task and works on it in a branch of its own. [Tirion](https://github.com/tirioncode/tirion) writes the fix.
3. The fix must be small and stay in its file. Then it must pass the build, the tests that belong to the file, a check that the issue is gone, and SonarQube's quality gate on a draft pull request, which the worker has scanned itself.
4. A fix that fails gets one more try. After that the file is left for a person, with the reason.
5. At the end time, or when the budget is used up, the shift stops and control writes the report.

| Part | Command | Job |
|---|---|---|
| Control | `npm run control` | Plans, watches the end time and the budget, writes the report |
| Workers | `npm run workers` | Keeps one worker running for every running shift |
| PostgreSQL | | The only shared state: shifts, tasks, events, checkpoints, encrypted keys |

The agents and the steps of a task run on [Omega](https://www.npmjs.com/package/@future-agi/omega-core).

### What is safe to fix

[`config/rules.json`](config/rules.json) holds the rules: nine that are fixed by default, and some that never are. A repository connected in the app can have its own list. Issues must also be about maintainability only, with low or medium severity.

### How it survives a crash

- Progress is saved in PostgreSQL after every step, and every fix is pushed before it is checked.
- A worker holds a task for 45 seconds at a time. When it dies, another one takes over from the last pushed commit.
- Every takeover gets a higher ticket number, and the database refuses writes with an old one. A worker that wakes up late cannot undo newer work.
- Pull requests are found by their label, so a repeated step does not open a second one.

A step that was interrupted may run again. The tests in `test/interruptedNight.test.js` kill control and workers in the middle of a fix and check that each file is still fixed once.

## Install it on a server

Follow the [server guide](deploy/systemd/README.md). One script installs the engine, its database and the app.

## Run it on your computer

Workers need Linux, macOS or WSL, because Omega cannot run commands on Windows itself. You need Node.js 22.18 or newer, Docker or your own PostgreSQL 16 or newer, the `gh` CLI, and Tirion signed in to a model.

```bash
cd engine
npm ci
cp .env.example .env      # then fill it in, see below
docker compose up -d      # PostgreSQL, when you have none
npm run migrate
npm run doctor            # says what is missing
npm run control           # in one terminal
npm run workers           # in another
```

In `.env`:

- `DATABASE_URL` is the PostgreSQL database. The app's `.env` needs the same one as `MAIN_DATABASE_URL`. With Docker, its password is `POSTGRES_PASSWORD`.
- `ENCRYPTION_MASTER_KEY` must be the same as in the app's `.env`. Connected repositories then bring their own GitHub and SonarQube keys.
- The other settings have defaults, explained in [`.env.example`](.env.example).

### Without the app

The engine can also work on one repository from the command line. Fill in the `SONAR_*` and `GITHUB_*` settings, and set `TARGET_REPO_DIR` to a clone of it with its packages installed.

| Command | What it does |
|---|---|
| `npm run submit -- <owner/repo>` | Checks everything a shift needs and creates it. `--help` shows the options |
| `npm run start -- <job>` | Starts it |
| `npm run status -- <job>` | Shows its tasks and latest events |
| `npm run stop -- <job>` | Stops it |
| `npm run report -- <job>` | Writes the report again |
| `npm run proof -- <job>` | Exports the events and results of a shift as files |

## Tests

```bash
export DATABASE_URL=postgres://...    # a user that may create databases
npm run migrate
npm test
npm run lint:secrets
```

Without `DATABASE_URL`, the tests that need PostgreSQL are skipped. The tests use stand-ins for Tirion, GitHub and SonarQube, so they cost nothing and change nothing outside your computer.

## Known limits

- Control and the database run on one machine. While it is down, workers wait and nothing is lost.
- SonarQube Cloud's free plan checks only the main branch and pull requests to it. That is why every fix is scanned as a draft pull request.
- The number of issues on the main branch goes down only after you merge.

## Folders

```text
src/control/   planner, end time and budget, report, command line
src/worker/    fix, checks, SonarQube scan, pull request
src/agents/    the Omega agents
src/shared/    database, GitHub, SonarQube, settings, encryption
db/migrations/ database changes, in order
prompts/       what Tirion is asked
deploy/        server installation
scripts/       machine check, crash tests, export
docs/          architecture and the build log
```

## Tools and license

Tirion was the main tool for building the engine. Claude Code helped with planning, prompts and reviews, and with the later changes. Gemini was the model behind Tirion.

[MIT](LICENSE)
