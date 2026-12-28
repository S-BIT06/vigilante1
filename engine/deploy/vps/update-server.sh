#!/usr/bin/env bash
# Installs a version of Vigilante on this server, or updates it: the engine in /opt/vigilante and
# the web app in /opt/vigilante-app, which is a clone of the repository. Run as root:
#
#   sudo bash /opt/vigilante-app/engine/deploy/vps/update-server.sh [--during-shift] [branch, tag or commit]
#
# Default version: main. The app is built and everything is backed up before anything is stopped. To go back,
# run it again with the commit it printed.
set -Eeuo pipefail

VIGILANTE_USER="vigilante"
ENGINE_DIR="/opt/vigilante"
APP_DIR="/opt/vigilante-app"
APP_DATA="/var/lib/vigilante-app"
BACKUPS="/var/backups/vigilante"
SERVICES=(vigilante-control vigilante-worker vigilante-app)
APP_PORT=3001

DURING_SHIFT=0
if [ "${1:-}" = "--during-shift" ]; then
  DURING_SHIFT=1
  shift
fi
REF="${1:-main}"

fail() {
  echo "update-server: $*" >&2
  exit 1
}

[ "$(id -u)" -eq 0 ] || fail "run as root: sudo bash $0"
[ -d "$APP_DIR/.git" ] || fail "$APP_DIR is missing: run bootstrap-ubuntu.sh first"
[ -f "$ENGINE_DIR/.env" ] || fail "$ENGINE_DIR/.env is missing: run bootstrap-ubuntu.sh first"

as_vigilante() {
  runuser -u "$VIGILANTE_USER" -- env HOME="/home/$VIGILANTE_USER" "$@"
}

# setting <file> <NAME>: the value of a setting, empty when it is not there.
setting() {
  sed -n "s/^$2=//p" "$1" | head -n 1
}

cd "$APP_DIR"

# First the new version is fetched, then its own copy of this script goes on.
if [ -z "${VIGILANTE_FROM:-}" ]; then
  exec 9>/run/lock/vigilante-update.lock
  flock -n 9 || fail "another update is running"
  VIGILANTE_FROM="$(as_vigilante git rev-parse HEAD)"
  as_vigilante git fetch --quiet --tags origin
  TARGET="$(as_vigilante git rev-parse --verify --quiet "origin/$REF^{commit}" || as_vigilante git rev-parse --verify --quiet "$REF^{commit}")" \
    || fail "unknown version: $REF"
  as_vigilante git checkout --quiet --force --detach "$TARGET"
  export VIGILANTE_FROM
  FLAGS=()
  [ "$DURING_SHIFT" -eq 1 ] && FLAGS+=(--during-shift)
  exec bash "$APP_DIR/engine/deploy/vps/update-server.sh" "${FLAGS[@]}" "$TARGET"
fi

DATABASE_URL="$(setting "$ENGINE_DIR/.env" DATABASE_URL)"
echo "Vigilante: $VIGILANTE_FROM -> $REF"

echo "[1/6] Looking for running shifts..."
RUNNING="$(runuser -u postgres -- psql -tA vigilante -c "SELECT count(*) FROM jobs WHERE status = 'running'" 2>/dev/null || echo 0)"
if [ "$RUNNING" -gt 0 ] && [ "$DURING_SHIFT" -eq 0 ]; then
  as_vigilante git checkout --quiet --force --detach "$VIGILANTE_FROM"
  fail "$RUNNING shift(s) are running. Wait or stop them first. With --during-shift they are interrupted and go on after the update."
fi

# Whatever fails from here on, the services are started again.
trap 'systemctl start "${SERVICES[@]}" || true; echo "The update did not finish. To go back: sudo bash $0 $VIGILANTE_FROM" >&2' ERR

echo "[2/6] Building the app..."
# The packages bring their own binaries, so no compiler is needed.
as_vigilante npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
BUILD_LOG="$(mktemp)"
as_vigilante npm run build >"$BUILD_LOG" 2>&1 || { tail -n 25 "$BUILD_LOG" >&2; false; }
rm -f "$BUILD_LOG"

echo "[3/6] Backing up..."
install -d -m 700 "$BACKUPS"
BACKUP="$BACKUPS/$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 "$BACKUP"
runuser -u postgres -- pg_dump -Fc vigilante >"$BACKUP/engine.dump"
cp -p "$ENGINE_DIR/.env" "$BACKUP/engine.env"
install -d -m 700 -o "$VIGILANTE_USER" -g "$VIGILANTE_USER" "$APP_DATA"
if [ -f "$APP_DIR/.env" ]; then cp -p "$APP_DIR/.env" "$BACKUP/app.env"; fi
if [ -f "$APP_DATA/vigilante.db" ]; then
  # SQLite's own copy, which is complete also while the app is writing.
  as_vigilante node -e 'new (require("better-sqlite3"))(process.argv[1]).backup(process.argv[2]).catch((e) => { console.error(e.message); process.exit(1); })' \
    "$APP_DATA/vigilante.db" "$APP_DATA/backup.db"
  mv "$APP_DATA/backup.db" "$BACKUP/app.db"
fi
echo "$VIGILANTE_FROM" >"$BACKUP/version"
echo "      $BACKUP"

echo "[4/6] Settings of the app..."
umask 077
if [ -z "$(setting "$ENGINE_DIR/.env" ENCRYPTION_MASTER_KEY)" ]; then
  KEY="$(openssl rand -hex 32)"
  if grep -q '^ENCRYPTION_MASTER_KEY=' "$ENGINE_DIR/.env"; then
    sed -i "s|^ENCRYPTION_MASTER_KEY=.*|ENCRYPTION_MASTER_KEY=$KEY|" "$ENGINE_DIR/.env"
  else
    echo "ENCRYPTION_MASTER_KEY=$KEY" >>"$ENGINE_DIR/.env"
  fi
  echo "      made a new ENCRYPTION_MASTER_KEY"
fi
if [ ! -f "$APP_DIR/.env" ]; then
  cat >"$APP_DIR/.env" <<SETTINGS
# The web app. See .env.example for what each setting does.
NODE_ENV=production
HOST=127.0.0.1
PORT=$APP_PORT
# The address in your browser, through the tunnel
APP_BASE_URL=http://localhost:$APP_PORT
API_BASE_URL=http://localhost:$APP_PORT
DATABASE_PATH=$APP_DATA/vigilante.db
SESSION_SECRET=$(openssl rand -hex 32)
# Both must match $ENGINE_DIR/.env
ENCRYPTION_MASTER_KEY=$(setting "$ENGINE_DIR/.env" ENCRYPTION_MASTER_KEY)
MAIN_DATABASE_URL=$DATABASE_URL
MAIN_ENGINE_DIR=$ENGINE_DIR
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
SETTINGS
  chown "$VIGILANTE_USER:$VIGILANTE_USER" "$APP_DIR/.env"
  echo "      wrote $APP_DIR/.env"
fi
[ "$(setting "$APP_DIR/.env" ENCRYPTION_MASTER_KEY)" = "$(setting "$ENGINE_DIR/.env" ENCRYPTION_MASTER_KEY)" ] \
  || fail "ENCRYPTION_MASTER_KEY differs between $APP_DIR/.env and $ENGINE_DIR/.env: the engine could not read the saved keys. Nothing was stopped."
umask 022

echo "[5/6] Installing the engine..."
systemctl stop "${SERVICES[@]}" 2>/dev/null || true
for DIR in config db deploy docs prompts scripts src test; do
  rm -rf "${ENGINE_DIR:?}/$DIR"
  as_vigilante cp -r "$APP_DIR/engine/$DIR" "$ENGINE_DIR/$DIR"
done
find "$APP_DIR/engine" -maxdepth 1 -type f ! -name .env -exec install -o "$VIGILANTE_USER" -g "$VIGILANTE_USER" -m 644 -t "$ENGINE_DIR" {} +
install -d -o "$VIGILANTE_USER" -g "$VIGILANTE_USER" "$ENGINE_DIR/runs"
cd "$ENGINE_DIR"
as_vigilante npm ci --omit=dev --no-audit --no-fund --loglevel=error
as_vigilante npm run migrate --silent
install -m 644 -t /etc/systemd/system deploy/systemd/vigilante-*.service deploy/systemd/vigilante-chaos.timer
systemctl daemon-reload

echo "[6/6] Starting..."
systemctl enable --now "${SERVICES[@]}"
for _ in $(seq 1 30); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS --max-time 2 "http://127.0.0.1:$APP_PORT/api/health" >/dev/null
systemctl is-active --quiet "${SERVICES[@]}"
trap - ERR
if ss -ltnH "sport = :$APP_PORT" | grep -qv '127.0.0.1'; then
  fail "the app can be reached from outside: set HOST=127.0.0.1 in $APP_DIR/.env and restart vigilante-app"
fi
echo "Vigilante $(git -C "$APP_DIR" -c safe.directory="$APP_DIR" rev-parse --short HEAD) is running, for this machine only, on port $APP_PORT."
if [ "$VIGILANTE_FROM" = "$REF" ]; then
  echo "There is no other version of the app here to go back to. The backup is in $BACKUP."
else
  echo "To go back: sudo bash $APP_DIR/engine/deploy/vps/update-server.sh $VIGILANTE_FROM"
fi
