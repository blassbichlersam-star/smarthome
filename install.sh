#!/usr/bin/env bash
set -euo pipefail

# Smarthome Linux-Server-Installer
# Verwendung:
#   curl -fsSL <SERVER-URL>/install.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/blassbichlersam-star/smarthome/main/install.sh | sudo bash

DEFAULT_BUNDLE_URL="__SMARTHOME_DEFAULT_BUNDLE_URL__"
case "$DEFAULT_BUNDLE_URL" in
  __SMARTHOME_*) DEFAULT_BUNDLE_URL="" ;;
esac

REPO_URL="${SMARTHOME_REPO:-https://github.com/blassbichlersam-star/smarthome.git}"
BRANCH="${SMARTHOME_BRANCH:-main}"
REF="${SMARTHOME_REF:-}"
BUNDLE_URL="${SMARTHOME_BUNDLE_URL:-$DEFAULT_BUNDLE_URL}"
BUNDLE_SHA256="${SMARTHOME_BUNDLE_SHA256:-}"
INSTALL_DIR="${SMARTHOME_INSTALL_DIR:-/opt/smarthome}"
DATA_DIR="${SMARTHOME_DATA_DIR:-/var/lib/smarthome}"
ENV_FILE="${SMARTHOME_ENV_FILE:-/etc/smarthome/smarthome.env}"
BACKUP_DIR="${SMARTHOME_BACKUP_DIR:-/var/backups/smarthome}"
SERVICE_NAME="smarthome"
SERVICE_USER="${SMARTHOME_SERVICE_USER:-smarthome}"
PORT="${SMARTHOME_PORT:-3000}"
HTTPS_PORT="${SMARTHOME_HTTPS_PORT:-3443}"
HOST="${SMARTHOME_HOST:-0.0.0.0}"
ADMIN_PASSWORD="${SMARTHOME_ADMIN_PASSWORD:-}"
NO_SERVICE="${SMARTHOME_NO_SERVICE:-0}"
REBUILD_APPS="${SMARTHOME_REBUILD_APPS:-0}"
SKIP_APP_BUILD="${SMARTHOME_SKIP_APP_BUILD:-0}"
DO_UPDATE=0
DO_BACKUP=0
DO_UNINSTALL=0
DO_PURGE=0

log()  { printf '\033[1;34m[Smarthome]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[OK]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[WARNUNG]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[FEHLER]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Smarthome Linux Installer

Optionen:
  --port <port>              HTTP/WebSocket-Port (Standard: 3000)
  --https-port <port>        HTTPS-Port für Web Serial / Web Bluetooth (Standard: 3443, 0 = aus)
  --dir <pfad>               Installationsverzeichnis (Standard: /opt/smarthome)
  --data-dir <pfad>          Datenverzeichnis (Standard: /var/lib/smarthome)
  --user <benutzer>          Systembenutzer für den Dienst (Standard: smarthome)
  --admin-password <pw>      Optional: Admin-Passwort (>= 10 Zeichen) vorab setzen
  --bundle-url <url>         Tarball-URL für direkte Installation
  --sha256 <hex>             Erwartete SHA-256-Prüfsumme für Bundle/Archiv (64 Hex-Zeichen)
  --repo <git-url>           Git-Repository (Standard: blassbichlersam-star/smarthome)
  --branch <branch>          Git-Branch (Standard: main)
  --ref <tag|commit>         Fester Release-Tag oder Commit-SHA (empfohlen statt main)
  --no-service               Keinen systemd-Dienst einrichten
  --rebuild-apps             Macropad-Studio (.exe & Linux) immer neu bauen
  --skip-app-build           Keinen Macropad-Studio Build ausführen
  --backup                   Sicherung von Datenverzeichnis & Konfiguration erstellen
  --update                   Bestehende Installation inkl. Vorab-Backup aktualisieren
  --uninstall                Smarthome-Dienst und Programmdateien entfernen
  --purge                    Bei --uninstall auch Daten und Konfiguration löschen
  -h, --help                 Diese Hilfe anzeigen
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:?Wert für --port fehlt}"; shift 2 ;;
    --https-port) HTTPS_PORT="${2:?Wert für --https-port fehlt}"; shift 2 ;;
    --dir) INSTALL_DIR="${2:?Wert für --dir fehlt}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?Wert für --data-dir fehlt}"; shift 2 ;;
    --user) SERVICE_USER="${2:?Wert für --user fehlt}"; shift 2 ;;
    --admin-password) ADMIN_PASSWORD="${2:?Wert für --admin-password fehlt}"; shift 2 ;;
    --bundle-url) BUNDLE_URL="${2:?Wert für --bundle-url fehlt}"; shift 2 ;;
    --sha256) BUNDLE_SHA256="${2:?Wert für --sha256 fehlt}"; shift 2 ;;
    --repo) REPO_URL="${2:?Wert für --repo fehlt}"; BUNDLE_URL=""; shift 2 ;;
    --branch) BRANCH="${2:?Wert für --branch fehlt}"; shift 2 ;;
    --ref) REF="${2:?Wert für --ref fehlt}"; shift 2 ;;
    --no-service) NO_SERVICE=1; shift ;;
    --rebuild-apps) REBUILD_APPS=1; shift ;;
    --skip-app-build) SKIP_APP_BUILD=1; shift ;;
    --backup) DO_BACKUP=1; shift ;;
    --update) DO_UPDATE=1; shift ;;
    --uninstall) DO_UNINSTALL=1; shift ;;
    --purge) DO_PURGE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "Unbekannte Option: $1 (siehe --help)" ;;
  esac
done

if [ "$(uname -s)" != "Linux" ]; then
  fail "Dieses Installationsskript unterstützt nur Linux."
fi

if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  fail "Ungültiger Port: $PORT"
fi

if ! [[ "$HTTPS_PORT" =~ ^[0-9]+$ ]] || [ "$HTTPS_PORT" -lt 0 ] || [ "$HTTPS_PORT" -gt 65535 ]; then
  fail "Ungültiger HTTPS-Port: $HTTPS_PORT"
fi

if [ -n "$ADMIN_PASSWORD" ]; then
  if [ "${#ADMIN_PASSWORD}" -lt 10 ]; then
    fail "SMARTHOME_ADMIN_PASSWORD muss mindestens 10 Zeichen lang sein."
  fi
  if printf '%s' "$ADMIN_PASSWORD" | LC_ALL=C grep -q '[[:cntrl:]]'; then
    fail "SMARTHOME_ADMIN_PASSWORD darf keine Zeilenumbrüche oder Steuerzeichen enthalten."
  fi
fi

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    fail "Root-Rechte erforderlich. Bitte mit 'sudo bash' ausführen."
  fi
}

create_backup() {
  local ts archive db_file
  local sources=()
  [ -d "$DATA_DIR" ] && sources+=("$DATA_DIR")
  [ -f "$ENV_FILE" ] && sources+=("$ENV_FILE")
  if [ "${#sources[@]}" -eq 0 ]; then
    warn "Keine Daten unter $DATA_DIR oder $ENV_FILE für Backup gefunden."
    return 0
  fi
  db_file="${DATA_DIR}/smarthome-production.sqlite"
  if [ ! -f "$db_file" ] && [ -f "${DATA_DIR}/smarthome.db" ]; then
    db_file="${DATA_DIR}/smarthome.db"
  fi
  if [ -f "$db_file" ] && node_version_ok; then
    run_root node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); db.close();" "$db_file" >/dev/null 2>&1 || true
  fi
  ts="$(date +%Y%m%d-%H%M%S)"
  archive="${BACKUP_DIR}/smarthome-backup-${ts}.tar.gz"
  run_root mkdir -p "$BACKUP_DIR"
  run_root tar -czf "$archive" "${sources[@]}"
  run_root chmod 600 "$archive"
  ok "Backup erstellt: $archive"
}

node_version_ok() {
  if ! command -v node >/dev/null 2>&1; then
    return 1
  fi
  node -e 'const [maj, min] = process.versions.node.split(".").map(Number); process.exit(maj > 22 || (maj === 22 && min >= 13) ? 0 : 1);' >/dev/null 2>&1
}

if [ "$DO_BACKUP" -eq 1 ] && [ "$DO_UPDATE" -eq 0 ]; then
  create_backup
  exit 0
fi

if [ "$DO_UNINSTALL" -eq 1 ]; then
  log "Deinstalliere Smarthome..."
  if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    run_root systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
    run_root systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
    run_root rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
    run_root systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  run_root rm -f "/etc/logrotate.d/${SERVICE_NAME}"
  run_root rm -rf "$INSTALL_DIR"
  if [ "$DO_PURGE" -eq 1 ]; then
    run_root rm -rf "$DATA_DIR" "$(dirname "$ENV_FILE")"
    ok "Smarthome inkl. Daten und Konfiguration vollständig entfernt."
  else
    ok "Smarthome-Programmdateien entfernt. Daten bleiben unter $DATA_DIR erhalten."
  fi
  exit 0
fi

detect_pkg_mgr() {
  if command -v apt-get >/dev/null 2>&1; then echo "apt"
  elif command -v dnf >/dev/null 2>&1; then echo "dnf"
  elif command -v yum >/dev/null 2>&1; then echo "yum"
  elif command -v pacman >/dev/null 2>&1; then echo "pacman"
  elif command -v apk >/dev/null 2>&1; then echo "apk"
  else echo "unknown"
  fi
}

PKG_MGR="$(detect_pkg_mgr)"

install_packages() {
  case "$PKG_MGR" in
    apt)
      run_root env DEBIAN_FRONTEND=noninteractive apt-get update -qq
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
      ;;
    dnf) run_root dnf install -y -q "$@" ;;
    yum) run_root yum install -y -q "$@" ;;
    pacman) run_root pacman -Sy --noconfirm --needed "$@" ;;
    apk) run_root apk add --no-cache "$@" ;;
    *) fail "Kein unterstützter Paketmanager (apt, dnf, yum, pacman, apk) gefunden." ;;
  esac
}

ensure_base_tools() {
  local missing=()
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  command -v tar >/dev/null 2>&1 || missing+=(tar)
  command -v openssl >/dev/null 2>&1 || missing+=(openssl)
  if [ "${#missing[@]}" -gt 0 ]; then
    log "Installiere Basis-Pakete: ${missing[*]}"
    install_packages "${missing[@]}"
  fi
}

ensure_nodejs() {
  if node_version_ok && command -v npm >/dev/null 2>&1; then
    ok "Node.js $(node -v) (>= 22.13) gefunden."
    return
  fi

  log "Installiere/aktualisiere Node.js 22 LTS (>= 22.13 für node:sqlite)..."
  case "$PKG_MGR" in
    apt)
      install_packages ca-certificates curl gnupg
      curl -fsSL https://deb.nodesource.com/setup_22.x | run_root bash -
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs
      ;;
    dnf|yum)
      install_packages ca-certificates curl
      curl -fsSL https://rpm.nodesource.com/setup_22.x | run_root bash -
      install_packages nodejs
      ;;
    pacman)
      install_packages nodejs npm
      ;;
    apk)
      install_packages nodejs npm
      ;;
    *)
      fail "Bitte Node.js >= 22.13 manuell installieren und Skript erneut starten."
      ;;
  esac

  if ! node_version_ok || ! command -v npm >/dev/null 2>&1; then
    fail "Node.js >= 22.13 (erforderlich für node:sqlite) konnte nicht installiert werden (gefunden: $(node -v 2>/dev/null || echo keine))."
  fi
  ok "Node.js $(node -v) bereit."
}

ensure_tls_cert() {
  local tls_dir cert_path key_path san_list lan_ip host_name
  if [ "$HTTPS_PORT" -eq 0 ]; then
    return 0
  fi
  tls_dir="${DATA_DIR}/tls"
  cert_path="${tls_dir}/cert.pem"
  key_path="${tls_dir}/key.pem"
  if run_root test -f "$cert_path" && run_root test -f "$key_path"; then
    ok "Vorhandenes TLS-Zertifikat unter $tls_dir wird verwendet."
    return 0
  fi
  if ! command -v openssl >/dev/null 2>&1; then
    warn "openssl nicht verfügbar – überspringe automatische TLS-Zertifikatserzeugung."
    return 0
  fi
  run_root mkdir -p "$tls_dir"
  host_name="$(hostname 2>/dev/null || echo smarthome.local)"
  lan_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  san_list="DNS:localhost,DNS:${host_name},IP:127.0.0.1"
  if [ -n "$lan_ip" ]; then
    san_list="${san_list},IP:${lan_ip}"
  fi
  log "Erzeuge selbstsigniertes TLS-Zertifikat für HTTPS (Web Bluetooth / Web Serial)..."
  run_root openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes \
    -keyout "$key_path" -out "$cert_path" \
    -subj "/CN=${host_name}" \
    -addext "subjectAltName=${san_list}" >/dev/null 2>&1 || \
  run_root openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes \
    -keyout "$key_path" -out "$cert_path" \
    -subj "/CN=${host_name}" >/dev/null 2>&1
  run_root chmod 600 "$key_path"
  run_root chmod 644 "$cert_path"
  ok "TLS-Zertifikat erstellt: $cert_path"
}

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

SRC_DIR="$TMP_DIR/src"

verify_sha256() {
  local file_path="$1"
  local expected="${2:-}"
  if [ -z "$expected" ]; then
    return 0
  fi
  expected="$(printf '%s' "$expected" | tr 'A-F' 'a-f')"
  if ! [[ "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    fail "Ungültiges SHA-256-Format für --sha256 (erwartet 64 Hex-Zeichen)."
  fi
  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file_path" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file_path" | awk '{print tolower($1)}')"
  else
    fail "Weder sha256sum noch shasum gefunden – Prüfsumme kann nicht verifiziert werden."
  fi
  if [ "$actual" != "$expected" ]; then
    fail "SHA-256-Prüfsumme stimmt nicht überein! Erwartet: $expected, erhalten: $actual"
  fi
  ok "SHA-256-Prüfsumme verifiziert ($actual)."
}

fetch_sources() {
  rm -rf "$SRC_DIR"
  mkdir -p "$SRC_DIR"

  if [ -z "$REF" ] && [ -z "$BUNDLE_SHA256" ] && [ "$BRANCH" = "main" ]; then
    warn "Ungepinnte Installation vom Branch 'main'. Für Produktivsysteme --ref <tag|commit> oder --bundle-url + --sha256 verwenden."
  fi

  if [ -n "$BUNDLE_URL" ]; then
    log "Lade Smarthome-Paket von $BUNDLE_URL ..."
    if curl -fsSL "$BUNDLE_URL" -o "$TMP_DIR/bundle.tar.gz"; then
      verify_sha256 "$TMP_DIR/bundle.tar.gz" "$BUNDLE_SHA256"
      tar -xzf "$TMP_DIR/bundle.tar.gz" -C "$SRC_DIR"
      if [ -f "$SRC_DIR/package.json" ] && [ -f "$SRC_DIR/server/index.ts" ]; then
        ok "App-Paket erfolgreich geladen."
        return 0
      fi
    fi
    if [ -n "$BUNDLE_SHA256" ]; then
      fail "Bundle-Download mit erwarteter SHA-256-Prüfsumme fehlgeschlagen (kein unverified Fallback)."
    fi
    warn "Direkter Paket-Download von $BUNDLE_URL fehlgeschlagen, versuche GitHub-Repository..."
    rm -rf "$SRC_DIR"
    mkdir -p "$SRC_DIR"
  fi

  if command -v git >/dev/null 2>&1; then
    if [ -n "$REF" ]; then
      log "Klone Repository $REPO_URL (fester Ref: $REF)..."
      rm -rf "$SRC_DIR"
      if git clone --depth 1 --branch "$REF" "$REPO_URL" "$SRC_DIR" >/dev/null 2>&1 || \
         (git clone "$REPO_URL" "$SRC_DIR" >/dev/null 2>&1 && git -C "$SRC_DIR" checkout --detach "$REF" >/dev/null 2>&1); then
        if [ -f "$SRC_DIR/package.json" ] && [ -f "$SRC_DIR/server/index.ts" ]; then
          ok "Repository auf festem Ref '$REF' ausgecheckt."
          return 0
        fi
      fi
      warn "git clone/checkout für Ref '$REF' fehlgeschlagen, versuche GitHub-Archiv per curl..."
    else
      log "Klone Repository $REPO_URL (Branch: $BRANCH)..."
      rm -rf "$SRC_DIR"
      if git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$SRC_DIR" >/dev/null 2>&1; then
        if [ -f "$SRC_DIR/package.json" ] && [ -f "$SRC_DIR/server/index.ts" ]; then
          ok "Repository geklont."
          return 0
        fi
      fi
      warn "git clone fehlgeschlagen, versuche GitHub-Archiv per curl..."
    fi
    rm -rf "$SRC_DIR"
    mkdir -p "$SRC_DIR"
  fi

  # Fallback: GitHub Archiv via curl + tar (ohne git)
  local archive_url
  if [ -n "$REF" ]; then
    archive_url="${REPO_URL%.git}/archive/${REF}.tar.gz"
  else
    archive_url="${REPO_URL%.git}/archive/refs/heads/${BRANCH}.tar.gz"
  fi
  log "Lade Repository-Archiv von $archive_url ..."
  curl -fsSL "$archive_url" -o "$TMP_DIR/repo.tar.gz" || fail "Quellcode konnte weder über Bundle-URL noch über GitHub geladen werden."
  verify_sha256 "$TMP_DIR/repo.tar.gz" "$BUNDLE_SHA256"
  tar -xzf "$TMP_DIR/repo.tar.gz" -C "$SRC_DIR" --strip-components=1
  if [ ! -f "$SRC_DIR/package.json" ] || [ ! -f "$SRC_DIR/server/index.ts" ]; then
    fail "Heruntergeladenes Archiv ist unvollständig (package.json/server/index.ts fehlt)."
  fi
  ok "Repository-Archiv geladen."
}

ensure_service_user() {
  if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    log "Lege Systembenutzer '$SERVICE_USER' an..."
    if command -v useradd >/dev/null 2>&1; then
      run_root useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER" || \
        run_root useradd --system --home-dir "$DATA_DIR" --shell /bin/false "$SERVICE_USER"
    elif command -v adduser >/dev/null 2>&1; then
      run_root adduser -S -D -H -h "$DATA_DIR" "$SERVICE_USER"
    else
      fail "Weder useradd noch adduser gefunden."
    fi
  fi
  if getent group dialout >/dev/null 2>&1; then
    run_root usermod -aG dialout "$SERVICE_USER" >/dev/null 2>&1 || true
  fi
  if getent group bluetooth >/dev/null 2>&1; then
    run_root usermod -aG bluetooth "$SERVICE_USER" >/dev/null 2>&1 || true
  fi
}

log "Starte Smarthome-Installation..."
ensure_base_tools
ensure_nodejs

fetch_sources

HAS_SYSTEMD=0
if [ "$NO_SERVICE" -eq 0 ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  HAS_SYSTEMD=1
  ensure_service_user
  if run_root systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    log "Stoppe laufenden Dienst vor Backup/Update..."
    run_root systemctl stop "$SERVICE_NAME"
  fi
fi

if [ "$DO_UPDATE" -eq 1 ]; then
  create_backup
fi

log "Installiere Programmdateien nach $INSTALL_DIR ..."
run_root mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$(dirname "$ENV_FILE")"

for item in boards public server shared deploy docs macropad-app dist-macropad package.json bun.lock package-lock.json tsconfig.json .env.example metadata.json install.sh; do
  if [ -e "$SRC_DIR/$item" ]; then
    stage_path="${INSTALL_DIR}/.${item}.new.$$"
    backup_path="${INSTALL_DIR}/.${item}.old.$$"
    run_root rm -rf "$stage_path" "$backup_path"
    run_root cp -R "$SRC_DIR/$item" "$stage_path"
    if [ -e "${INSTALL_DIR}/${item}" ]; then
      run_root mv "${INSTALL_DIR}/${item}" "$backup_path"
    fi
    if run_root mv "$stage_path" "${INSTALL_DIR}/${item}"; then
      run_root rm -rf "$backup_path"
    else
      if [ -e "$backup_path" ]; then
        run_root mv "$backup_path" "${INSTALL_DIR}/${item}"
      fi
      fail "Atomares Aktualisieren von '$item' fehlgeschlagen."
    fi
  fi
done
run_root chmod +x "$INSTALL_DIR/install.sh" 2>/dev/null || true

if ! run_root test -f "$INSTALL_DIR/package.json"; then
  fail "Kopieren fehlgeschlagen: $INSTALL_DIR/package.json nicht gefunden."
fi

if ! run_root test -f "$INSTALL_DIR/shared/tokens.css"; then
  fail "Kopieren fehlgeschlagen: $INSTALL_DIR/shared/tokens.css nicht gefunden."
fi

ensure_tls_cert

TLS_CERT_FILE="${DATA_DIR}/tls/cert.pem"
TLS_KEY_FILE="${DATA_DIR}/tls/key.pem"

if ! run_root test -f "$ENV_FILE"; then
  log "Erstelle Konfigurationsdatei $ENV_FILE ..."
  {
    printf 'NODE_ENV=production\n'
    printf 'TZ=%s\n' "${TZ:-Europe/Berlin}"
    printf 'HOST=%s\n' "$HOST"
    printf 'SMARTHOME_HOST=%s\n' "$HOST"
    printf 'PORT=%s\n' "$PORT"
    printf 'SMARTHOME_PORT=%s\n' "$PORT"
    printf 'SMARTHOME_HTTPS_PORT=%s\n' "$HTTPS_PORT"
    if [ "$HTTPS_PORT" -gt 0 ] && run_root test -f "$TLS_CERT_FILE" && run_root test -f "$TLS_KEY_FILE"; then
      printf 'SMARTHOME_TLS_CERT=%s\n' "$TLS_CERT_FILE"
      printf 'SMARTHOME_TLS_KEY=%s\n' "$TLS_KEY_FILE"
    fi
    printf 'SMARTHOME_DATA_DIR=%s\n' "$DATA_DIR"
    printf 'SMARTHOME_TRUST_PROXY=0\n'
    if [ -n "$ADMIN_PASSWORD" ]; then
      SAFE_ADMIN_PW="$(printf '%s' "$ADMIN_PASSWORD" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\$/\\$/g')"
      printf 'SMARTHOME_ADMIN_PASSWORD="%s"\n' "$SAFE_ADMIN_PW"
    fi
  } | run_root tee "$ENV_FILE" >/dev/null
  run_root chmod 600 "$ENV_FILE"
else
  ok "Bestehende Konfiguration $ENV_FILE wird beibehalten."
  if ! run_root grep -q '^NODE_ENV=' "$ENV_FILE"; then
    printf '\nNODE_ENV=production\n' | run_root tee -a "$ENV_FILE" >/dev/null
  fi
  if ! run_root grep -q '^SMARTHOME_HOST=' "$ENV_FILE"; then
    printf 'SMARTHOME_HOST=%s\n' "$HOST" | run_root tee -a "$ENV_FILE" >/dev/null
  fi
  if ! run_root grep -q '^TZ=' "$ENV_FILE"; then
    printf 'TZ=%s\n' "${TZ:-Europe/Berlin}" | run_root tee -a "$ENV_FILE" >/dev/null
  fi
  if [ "$HTTPS_PORT" -gt 0 ] && run_root test -f "$TLS_CERT_FILE" && ! run_root grep -q '^SMARTHOME_TLS_CERT=' "$ENV_FILE"; then
    {
      printf 'SMARTHOME_HTTPS_PORT=%s\n' "$HTTPS_PORT"
      printf 'SMARTHOME_TLS_CERT=%s\n' "$TLS_CERT_FILE"
      printf 'SMARTHOME_TLS_KEY=%s\n' "$TLS_KEY_FILE"
    } | run_root tee -a "$ENV_FILE" >/dev/null
  fi
fi

log "Installiere Node-Abhängigkeiten & prüfe TypeScript-Build..."
HOST_NODE_ARCH="$(node -e 'process.stdout.write(process.arch)')"
LOCK_SUPPORTS_ARCH=0
if run_root test -f "$INSTALL_DIR/package-lock.json" && run_root grep -q "\"@typescript/typescript-linux-${HOST_NODE_ARCH}\"" "$INSTALL_DIR/package-lock.json"; then
  LOCK_SUPPORTS_ARCH=1
fi

if [ "$LOCK_SUPPORTS_ARCH" -eq 1 ]; then
  run_root npm --prefix "$INSTALL_DIR" ci --omit=dev --no-audit --no-fund
else
  if run_root test -f "$INSTALL_DIR/package-lock.json" || run_root test -f "$INSTALL_DIR/node_modules/.package-lock.json"; then
    log "Architektur '$HOST_NODE_ARCH' nicht im Lockfile – installiere plattformspezifische Pakete..."
    run_root rm -f "$INSTALL_DIR/package-lock.json" "$INSTALL_DIR/node_modules/.package-lock.json"
  fi
  if ! run_root test -d "$INSTALL_DIR/node_modules/@typescript/typescript-linux-${HOST_NODE_ARCH}"; then
    run_root rm -rf "$INSTALL_DIR/node_modules/typescript" "$INSTALL_DIR/node_modules/@typescript"
  fi
  run_root npm --prefix "$INSTALL_DIR" install --omit=dev --no-package-lock --no-audit --no-fund
fi

if ! BUILD_OUT="$(run_root npm --prefix "$INSTALL_DIR" run build 2>&1)"; then
  printf '%s\n' "$BUILD_OUT" >&2
  if printf '%s' "$BUILD_OUT" | grep -q "Unable to resolve @typescript/typescript-"; then
    warn "TypeScript-Native-Binary für '$HOST_NODE_ARCH' fehlt – versuche Nachinstallation..."
    if run_root npm --prefix "$INSTALL_DIR" install --no-save --no-package-lock --no-audit --no-fund "@typescript/typescript-linux-${HOST_NODE_ARCH}" >/dev/null 2>&1; then
      run_root npm --prefix "$INSTALL_DIR" run build
    else
      warn "Kein TypeScript-Compiler-Binary für '$HOST_NODE_ARCH' verfügbar; Laufzeit nutzt tsx und startet trotzdem."
    fi
  else
    fail "TypeScript-Build fehlgeschlagen."
  fi
fi

if [ "$SKIP_APP_BUILD" -eq 0 ] && run_root test -f "$INSTALL_DIR/macropad-app/build-exe.ts"; then
  if [ "$REBUILD_APPS" -eq 1 ] || [ ! -f "$SRC_DIR/dist-macropad/Macropad-Studio-win.exe" ] || ! run_root test -f "$INSTALL_DIR/dist-macropad/Macropad-Studio-win.exe"; then
    log "Erstelle ausführbare Macropad Studio App (.exe / Linux)..."
    if ! run_root test -d "$INSTALL_DIR/node_modules/@esbuild/linux-${HOST_NODE_ARCH}"; then
      run_root rm -rf "$INSTALL_DIR/node_modules/esbuild" "$INSTALL_DIR/node_modules/@esbuild"
    fi
    if run_root npm --prefix "$INSTALL_DIR" install --no-save --no-package-lock --no-audit --no-fund esbuild @yao-pkg/pkg >/dev/null 2>&1; then
      run_root npm --prefix "$INSTALL_DIR" run build:macropad-exe || warn "Macropad-App Build übersprungen (später mit: cd $INSTALL_DIR && npm run build:macropad-exe)."
    else
      warn "Build-Tools für Macropad Studio konnten nicht geladen werden (später mit: cd $INSTALL_DIR && npm run build:macropad-exe)."
    fi
  fi
fi

if [ "$HAS_SYSTEMD" -eq 1 ]; then
  run_root chown -R "root:${SERVICE_USER}" "$INSTALL_DIR"
  run_root chmod -R g+rX,o-w "$INSTALL_DIR"
  run_root chown -R "${SERVICE_USER}:${SERVICE_USER}" "$DATA_DIR"
  run_root chmod 750 "$DATA_DIR"
  run_root chown "root:${SERVICE_USER}" "$ENV_FILE"
  run_root chmod 640 "$ENV_FILE"
  NODE_BIN="$(command -v node)"
  UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
  log "Richte systemd-Dienst unter $UNIT_PATH ein..."
  cat <<EOF | run_root tee "$UNIT_PATH" >/dev/null
[Unit]
Description=Smarthome Server
After=network-online.target bluetooth.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
Environment=TZ=${TZ:-Europe/Berlin}
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
EnvironmentFile=-${ENV_FILE}
ExecStart=${NODE_BIN} ${INSTALL_DIR}/node_modules/.bin/tsx ${INSTALL_DIR}/server/index.ts
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${DATA_DIR}
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
EOF

  if [ -d /etc/logrotate.d ]; then
    cat <<EOF | run_root tee "/etc/logrotate.d/${SERVICE_NAME}" >/dev/null
${DATA_DIR}/*.log {
  daily
  rotate 7
  compress
  missingok
  notifempty
  copytruncate
}
EOF
  fi

  run_root systemctl daemon-reload
  run_root systemctl enable --now "$SERVICE_NAME"

  READY=0
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:${PORT}/api/auth/config" >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 0.5
  done
  if [ "$READY" -eq 1 ]; then
    ok "Smarthome-Dienst läuft und antwortet auf Port $PORT."
  else
    warn "Dienst wurde gestartet, antwortet noch nicht auf Port $PORT. Prüfe: journalctl -u $SERVICE_NAME -n 50"
  fi
fi

SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
SERVER_IP="${SERVER_IP:-<SERVER-IP>}"

printf '\n'
ok "Installation abgeschlossen!"
printf '  Web-Oberfläche:   http://%s:%s/\n' "$SERVER_IP" "$PORT"
if [ "$HTTPS_PORT" -gt 0 ]; then
  printf '  HTTPS (USB/BLE):  https://%s:%s/\n' "$SERVER_IP" "$HTTPS_PORT"
fi
printf '  Konfiguration:    %s\n' "$ENV_FILE"
printf '  Datenverzeichnis: %s\n' "$DATA_DIR"
if [ "$HAS_SYSTEMD" -eq 1 ]; then
  printf '  Dienst-Status:    systemctl status %s\n' "$SERVICE_NAME"
  printf '  Live-Logs:        journalctl -u %s -f\n' "$SERVICE_NAME"
else
  printf '  Manueller Start:  cd %s && set -a && . %s && set +a && npm start\n' "$INSTALL_DIR" "$ENV_FILE"
fi
printf '\n'
