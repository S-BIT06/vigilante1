# Server guide

How Vigilante runs on an Ubuntu server (22.04 or 24.04), and how to look after it.

| Unit | What it runs |
|---|---|
| `vigilante-control` | Plans each shift, watches its end time and budget, writes the morning report |
| `vigilante-worker` | One worker for every running shift, started and restarted by itself |
| `vigilante-app` | The web app, on `127.0.0.1:3001` only |
| `vigilante-chaos` | A crash test at a random time in the night. **Off by default** |

| Place | What is there |
|---|---|
| `/opt/vigilante` | The engine, its settings in `.env`, its logs in `runs/` |
| `/opt/vigilante-app` | A clone of this repository with the built app, and the app's settings in `.env` |
| `/var/lib/vigilante-app/vigilante.db` | The app's database: accounts, repositories, reports |
| PostgreSQL database `vigilante` | Shifts, tasks, events and the encrypted keys of connected repositories |
| `/var/backups/vigilante` | A backup from before every update. Only root can read it, because it holds the settings with their keys |

Everything runs as the system user `vigilante`, and starts again after a crash or a reboot.

## Install

From Windows, in a clone of this repository:

```powershell
.\scripts\deploy-server.ps1 -VpsHost <user>@<server> -KeyPath <your SSH key>
```

Or on the server itself:

```bash
curl -fsSLO https://raw.githubusercontent.com/S-BIT06/vigilante1/main/engine/deploy/vps/bootstrap-ubuntu.sh
sudo bash bootstrap-ubuntu.sh
```

It installs Node.js, PostgreSQL and the GitHub CLI, adds 4 GB of swap on a server with less than 8 GB of memory (a SonarQube scan can need 3 GB), makes the settings and starts everything. Then install Tirion and sign it in to a model, as the script's last lines say, and check the machine:

```bash
sudo -u vigilante -H bash -c 'cd /opt/vigilante && npm run doctor'
```

Two settings to know:

- `ENCRYPTION_MASTER_KEY` must be the same in `/opt/vigilante/.env` and `/opt/vigilante-app/.env`. Keep a copy somewhere safe: without it, the saved keys cannot be read.
- `TIRION_MODELS` in `/opt/vigilante/.env` is optional. It is a comma-separated list of `<provider_profile>:<model>`, tried in order when a model runs out of quota.

After changing a setting: `sudo systemctl restart vigilante-control vigilante-worker vigilante-app`.

## Open the app

The app is closed to the internet. Open it from Windows with `.\scripts\tunnel-vps.ps1`, or from any computer with:

```bash
ssh -N -L 127.0.0.1:3001:127.0.0.1:3001 <user>@<server>
```

Then go to http://localhost:3001. Shifts do not need the tunnel.

## Update, and go back

```bash
sudo bash /opt/vigilante-app/engine/deploy/vps/update-server.sh            # the newest main
sudo bash /opt/vigilante-app/engine/deploy/vps/update-server.sh <commit>   # any version
```

It builds the app and makes a backup before it stops anything, and refuses while a shift is running. With `--during-shift` the shift is interrupted and goes on after the update. At the end it prints the command that goes back to the version you had.

Going back changes the programs, not the data. To restore data as well, stop the three services and use the files of one backup: `engine.dump` with `pg_restore --clean --if-exists -d vigilante`, and `app.db` as `/var/lib/vigilante-app/vigilante.db`, owned by `vigilante`. Delete `vigilante.db-wal` and `vigilante.db-shm` next to it first.

## Watch it

```bash
systemctl status vigilante-control vigilante-worker vigilante-app
sudo tail -f /opt/vigilante/runs/systemd-vigilante-worker.log
sudo tail -n 50 /opt/vigilante/runs/systemd-vigilante-app.log   # also has the confirmation links when no email server is set
```

Each service writes its own `systemd-<name>.log` there. Those of control and the worker have one JSON object per line. `journalctl -u <name>` shows only when a service started and stopped.

## Stop it

- **One shift:** stop it in the app.
- **One service:** `sudo systemctl stop vigilante-worker`. A worker gets 60 seconds to finish its step. The next start goes on with what is left.
- **Everything, also after a reboot:** `sudo systemctl disable --now vigilante-control vigilante-worker vigilante-app`.

## A second worker machine

Shifts go on when one of two worker machines dies. On the second machine, put the `engine/` folder in `/opt/vigilante`, run `npm ci`, and copy `.env` from the first with another `WORKER_ID`. `DATABASE_URL` must reach the first machine's PostgreSQL over a private network or a tunnel, never over the open internet. Then copy `vigilante-worker.service` to `/etc/systemd/system/` and enable only that one.

## Crash test

`vigilante-chaos.timer` kills the worker, with everything it started, once at a random time between 23:00 and 06:00 IST. The kill is written to `runs/chaos.log` and counted in the morning report. It runs as root because `systemctl kill` needs that. The timer is **not** enabled by the steps above. To turn it on:

```bash
sudo systemctl enable --now vigilante-chaos.timer
systemctl list-timers vigilante-chaos.timer   # when it fires next
```

To turn it off: `sudo systemctl disable --now vigilante-chaos.timer`.
