<img src="assets/banner.svg" alt="Vigilante: mission control for an overnight debugging agent." width="100%">

**Vigilante** works through safe code-quality issues while you sleep and leaves pull requests for you to review in the morning. This repository is my **dashboard edition**: a full web app for setting up, watching and reviewing a night shift.

> **Where this comes from.** Vigilante began as a team project by **codeforge** for the WeMakeDevs × Sonar × Future AGI Night Shift Hackathon 2026. The original is [S-BIT06/VIGILANTE](https://github.com/S-BIT06/VIGILANTE), and most of the engine in [`engine/`](engine) is my teammates' work. I built the web client and server around it here.

## A night shift, start to finish

```mermaid
flowchart LR
    A[Connect GitHub,<br/>SonarQube and a model] --> B[Pre-scan<br/>checks everything first]
    B --> C[Start shift<br/>time window and budget]
    C --> D[Agent fixes<br/>one task at a time]
    D --> E[Live dashboard]
    D --> F[Pull requests]
    F --> G[Morning report]
    G --> H((You review))
```

## What's inside

- **Live topology view** of the engine, its workers and recent events, with an inspector for each part
- **Guided setup and pre-scan,** so problems show up before the night starts
- **Limits that hold:** a shift stops at its time window, budget cap or pull request limit, and each task gets at most two attempts
- **Restart recovery:** interrupted shifts resume when the server comes back
- **Reports, task traces and code diffs** for reviewing what happened
- **Accounts** with Gmail, GitHub or Google sign-in. Saved credentials are encrypted
- **An owl** that watches your password strength

## Architecture

```mermaid
flowchart TB
    UI[client<br/>React, Tailwind, Three.js] -->|API and live events| API[server<br/>Fastify]
    API --> DB[(SQLite<br/>accounts, shifts, reports)]
    API --> W[Built-in shift runner]
    API -. optional .-> PG[(PostgreSQL)]
    ENG[engine<br/>control and workers] --> PG
```

The server can run shifts itself with SQLite, or show live data from the full engine through its PostgreSQL database.

## Run it

You need Node.js.

```bash
git clone https://github.com/S-BIT06/vigilante1.git
cd vigilante1
npm install
cp .env.example .env
npm run dev
```

In `.env`, replace `SESSION_SECRET` and `ENCRYPTION_MASTER_KEY` with your own random values. Then open http://localhost:5173.

If the install stops while building the SQLite module, run `npm install --ignore-scripts` instead.

GitHub and Google sign-in, email and the PostgreSQL connection are optional, and each has its own settings in `.env.example`. To run the full engine, follow [`engine/README.md`](engine/README.md).

| Command | What it does |
|---|---|
| `npm run dev` | Start the client and server |
| `npm run build` | Build everything |
| `npm test` | Run the client and server tests |

## Project layout

```text
client/    web app
server/    API, accounts, shift runner and engine bridge
shared/    types used by both
engine/    the distributed engine from the team project
scripts/   deploy the engine to a server and connect to it
```

## Credits

Dashboard edition by [Sobhith](https://github.com/S-BIT06). Engine by team codeforge, under its own [license](engine/LICENSE).
