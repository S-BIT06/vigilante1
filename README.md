<img src="assets/banner.svg" alt="Vigilante: mission control for an overnight debugging agent." width="100%">

**Vigilante** works through safe code-quality issues while you sleep and leaves pull requests for you to review in the morning. This repository is my **dashboard edition**: a full web app for setting up, watching and reviewing a night shift.

> **Where this comes from.** Vigilante began as a team project by **codeforge** for the WeMakeDevs × Sonar × Future AGI Night Shift Hackathon 2026. The original is [S-BIT06/VIGILANTE](https://github.com/S-BIT06/VIGILANTE), and most of the engine in [`engine/`](engine) is my teammates' work. I built the web client and server around it here.

## A night shift, start to finish

```mermaid
flowchart LR
    A[Connect a repository<br/>and SonarQube Cloud] --> B[Pre-scan<br/>checks everything first]
    B --> C[Start shift<br/>time window and budget]
    C --> D[Workers fix<br/>one file at a time]
    D --> E[Live dashboard]
    D --> F[Draft pull requests]
    F --> G[Morning report]
    G --> H((You review))
```

Vigilante works on JavaScript and TypeScript repositories that you connect in the app. It fixes only low-risk issues from [a short list of SonarQube rules](engine/config/rules.json), which you can change for each repository.

## What it promises

- **Every fix is checked** before you see it: the project builds, its tests pass, SonarQube Cloud's quality gate passes and the issue is gone. A file without usable tests can still be fixed, and its pull request is then labelled `untested`.
- **Nothing is merged for you.** Each file gets one draft pull request, and at most 10 are open per repository.
- **Limits that hold.** A shift stops at its end time and at its model budget. Each file gets at most two attempts.
- **It survives a crash.** Progress is saved after every step, so a shift goes on after a restart without repeating a finished fix.
- **Your keys are encrypted** where they are saved, and they are deleted from the server when you remove them in the app.

## Architecture

```mermaid
flowchart TB
    UI[client<br/>React, Tailwind, Three.js] -->|API and live events| API[server<br/>Fastify]
    API --> DB[(SQLite<br/>accounts, repositories, reports)]
    API -->|shifts and encrypted keys| PG[(PostgreSQL)]
    PG -->|progress| API
    ENG[engine<br/>control and workers] <--> PG
    ENG -->|draft pull requests| GH[GitHub]
    ENG -->|scans| SQ[SonarQube Cloud]
```

The app plans and shows shifts, and the [engine](engine/README.md) does the work. A shift goes on when the app or your PC is off, as long as the engine's machine is on.

## Run it on a server

You need an Ubuntu server (22.04 or 24.04) with 2 CPUs and 4 GB of memory, and an SSH key for it. From Windows, in a clone of this repository:

```powershell
.\scripts\deploy-server.ps1 -VpsHost <user>@<server> -KeyPath <your SSH key>
.\scripts\tunnel-vps.ps1 -VpsHost <user>@<server> -KeyPath <your SSH key>
```

The first command installs the engine, its database and the app, and run again later it updates them. It then says how to install Tirion, the tool that writes the fixes, and sign it in to a model. The second command opens the app at http://localhost:3001 through a private SSH tunnel. The app itself is never reachable from the internet.

To sign in with GitHub, create a [GitHub OAuth app](https://github.com/settings/developers) with the callback address `http://localhost:3001/api/auth/github/callback`, and put its ID and secret in `/opt/vigilante-app/.env` on the server. Without an email server in that file, confirmation links are written to the app's log on the server, `/opt/vigilante/runs/systemd-vigilante-app.log`.

Updating, going back to an earlier version, backups and logs are described in the [server guide](engine/deploy/systemd/README.md).

### Before the first shift

1. In the app, connect a repository with its GitHub token and SonarQube Cloud project.
2. In SonarQube Cloud, turn off **Automatic Analysis** for that project (Administration > Analysis Method). While it is on, SonarQube refuses the scans that Vigilante sends.
3. Run the pre-scan. It names anything that is still missing.

## Run it on your PC

For developing Vigilante. You need Node.js 22.18 or newer.

```bash
git clone https://github.com/S-BIT06/vigilante1.git
cd vigilante1
npm install
cp .env.example .env
npm run dev
```

In `.env`, replace `SESSION_SECRET` and `ENCRYPTION_MASTER_KEY` with your own random values. Then open http://localhost:5173.

If the install stops while building the SQLite module, run `npm install --ignore-scripts` instead.

The app starts this way, but shifts need PostgreSQL and a running engine. Follow [`engine/README.md`](engine/README.md) for those. The engine's workers need Linux, or WSL on Windows.

| Command | What it does |
|---|---|
| `npm run dev` | Start the client and server, and keep them up to date with your changes |
| `npm run build` | Build everything |
| `npm run typecheck` | Check the types |
| `npm test` | Run the client and server tests. Run `npm run build` first. The tests of whole shifts also need `npm ci` in `engine/` and `DATABASE_URL`, and are skipped without them |

GitHub runs all of these and the engine's tests on every pull request.

## Project layout

```text
client/    web app
server/    API, accounts, repositories, and the link to the engine
shared/    types used by both
engine/    plans, fixes, checks and reports; also the server's install scripts
scripts/   install on a server and open the app there, from Windows
```

## Credits

Dashboard edition by [Sobhith](https://github.com/S-BIT06). Engine by team codeforge, under its own [license](engine/LICENSE).
