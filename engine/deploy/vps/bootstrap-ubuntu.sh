#!/usr/bin/env bash
set -euo pipefail

# Sets up a fresh Ubuntu server (22.04 or 24.04) for Vigilante: PostgreSQL, the engine and the web
# app, all on this machine and closed to the internet. Safe to run again. Run as root:
#
#   sudo bash bootstrap-ubuntu.sh [branch, tag or commit]     (default: main)

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

VIGILANTE_USER="vigilante"
INSTALL_DIR="/opt/vigilante"
APP_DIR="/opt/vigilante-app"
SOURCE="https://github.com/S-BIT06/vigilante1.git"
REF="${1:-main}"

# A SonarQube scan of a whole repository can need 3 GB by itself.
echo "[1/7] Checking memory and adding a 4 GB swap file if needed..."
TOTAL_RAM_MB=$(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo)
if [ "$TOTAL_RAM_MB" -lt 7168 ] && ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -q '/swapfile' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
  echo "Enabled a 4 GB swap file (RAM=${TOTAL_RAM_MB}MB)."
fi

echo "[2/7] Installing base packages, Node.js 22, PostgreSQL, and GitHub CLI..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg postgresql postgresql-contrib openssl

NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJ=$(node -v | sed 's/^v//' | cut -d. -f1)
  NODE_MIN=$(node -v | sed 's/^v//' | cut -d. -f2)
  if [ "$NODE_MAJ" -gt 22 ] || { [ "$NODE_MAJ" -eq 22 ] && [ "$NODE_MIN" -ge 18 ]; }; then
    NEED_NODE=0
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! command -v gh >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -y && apt-get install -y gh
fi

echo "[3/7] Creating system user '$VIGILANTE_USER' and directory '$INSTALL_DIR'..."
if ! id "$VIGILANTE_USER" >/dev/null 2>&1; then
  useradd --system --create-home --shell /bin/bash "$VIGILANTE_USER"
fi
install -d -o "$VIGILANTE_USER" -g "$VIGILANTE_USER" "$INSTALL_DIR" "$INSTALL_DIR/runs" "$APP_DIR"

echo "[4/7] Fetching Vigilante..."
if [ ! -d "$APP_DIR/.git" ]; then
  sudo -u "$VIGILANTE_USER" -H git clone --quiet "$SOURCE" "$APP_DIR"
fi
sudo -u "$VIGILANTE_USER" -H git -C "$APP_DIR" fetch --quiet --tags origin
sudo -u "$VIGILANTE_USER" -H git -C "$APP_DIR" checkout --quiet --detach "origin/$REF" 2>/dev/null \
  || sudo -u "$VIGILANTE_USER" -H git -C "$APP_DIR" checkout --quiet --detach "$REF"

echo "[5/7] Ensuring PostgreSQL role and database 'vigilante'..."
systemctl enable --now postgresql
DB_EXISTS=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='vigilante'")
ROLE_EXISTS=$(sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='vigilante'")

if [ "$ROLE_EXISTS" != "1" ]; then
  GEN_PG_PASS=$(openssl rand -hex 18)
  sudo -u postgres psql -c "CREATE USER vigilante WITH PASSWORD '${GEN_PG_PASS}';"
else
  GEN_PG_PASS=""
fi
if [ "$DB_EXISTS" != "1" ]; then
  sudo -u postgres psql -c "CREATE DATABASE vigilante OWNER vigilante;"
fi

echo "[6/7] Settings of the engine..."
if [ ! -f "$INSTALL_DIR/.env" ]; then
  if [ -z "$GEN_PG_PASS" ]; then
    echo "The database user exists, but $INSTALL_DIR/.env does not. Restore it from /var/backups/vigilante, or create it from" >&2
    echo "$APP_DIR/engine/.env.example with the user's password in DATABASE_URL. Then run this again." >&2
    exit 1
  fi
  install -m 600 -o "$VIGILANTE_USER" -g "$VIGILANTE_USER" "$APP_DIR/engine/.env.example" "$INSTALL_DIR/.env"
  # Connected repositories bring their own keys, so the settings for one fixed repository stay empty.
  sed -i -E \
    -e "s#^DATABASE_URL=.*#DATABASE_URL=postgres://vigilante:${GEN_PG_PASS}@127.0.0.1:5432/vigilante#" \
    -e "s#^WORKER_ID=.*#WORKER_ID=vps#" \
    -e "s#^(SONAR_TOKEN|SONAR_ORGANIZATION|SONAR_PROJECT_KEY|GITHUB_TOKEN|GITHUB_REPO)=.*#\1=#" \
    "$INSTALL_DIR/.env"
  echo "Created $INSTALL_DIR/.env (only the service user can read it)."
fi

echo "[7/7] Installing the engine and the app..."
bash "$APP_DIR/engine/deploy/vps/update-server.sh" "$REF"

for CAND in "/home/$VIGILANTE_USER/.local/bin/tirion" "/home/$VIGILANTE_USER/.tirion/bin/tirion"; do
  if [ -x "$CAND" ] && [ ! -e /usr/local/bin/tirion ]; then
    ln -s "$CAND" /usr/local/bin/tirion
  fi
done

echo ""
echo "== Vigilante is installed =="
if ! command -v tirion >/dev/null 2>&1; then
  echo "Still to do on this server: install Tirion, which writes the fixes, and sign it in to a model:"
  echo "  sudo -u $VIGILANTE_USER -H bash -c 'curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh'"
  echo "  sudo -u $VIGILANTE_USER -H tirion vortex setup"
  echo "  sudo systemctl restart vigilante-worker"
fi
echo "On your PC, open the tunnel with scripts/tunnel-vps.ps1, then http://localhost:3001"
