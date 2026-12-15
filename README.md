# Smarthome

Smart-Home-Plattform mit rollenbasierter Rechteverwaltung, AES-256-GCM-Credential-Vault, SQLite-Datenhaltung, 13 Bündel-Gerätetypen, 11 Sensortreibern, Automationen (Schwellwerte, Zeitpläne, NOAA-Sonnenstand), globalen Szenen, MQTT + Home-Assistant-Discovery, OTA-Updates, Offline-PWA und Platinen-/Firmware-Generator (43 Boards).

## Schnellstart (Linux-Server per `curl`)

Direkt von einer laufenden Smarthome-Instanz installieren (Ubuntu, Debian, Raspberry Pi OS, Fedora/RHEL, Arch, Alpine):

```bash
curl -fsSL https://<DEINE-SERVER-URL>/install.sh | sudo bash
```

Oder direkt aus dem Repository:

```bash
curl -fsSL https://raw.githubusercontent.com/blassbichlersam-star/smarthome/main/install.sh | sudo bash
```

Das Skript richtet automatisch ein:
- Node.js >= 22.13 LTS (erforderlich für `node:sqlite`) und `NODE_ENV=production`
- Kopie aller Programmdateien inkl. `shared/`, `deploy/` und `package-lock.json` (`npm ci`) nach `/opt/smarthome`
- Persistente Konfiguration in `/etc/smarthome/smarthome.env` (inkl. `SMARTHOME_HOST`, `TZ`, `SMARTHOME_TRUST_PROXY`) und Datenverzeichnis `/var/lib/smarthome`
- Selbstsigniertes TLS-Zertifikat (`openssl`) unter `/var/lib/smarthome/tls/` für HTTPS auf Port `3443` (erforderlich für Web Bluetooth & Web Serial im LAN)
- `systemd`-Dienst (`smarthome.service`, Benutzer in `dialout`/`bluetooth`), `logrotate`-Regel und Health-Check auf `/api/health`
- Für direkte Bundle-Installationen über `/install.sh` auf einem Server kann optional `SMARTHOME_PUBLIC_BUNDLE_URL` gesetzt werden (oder `--bundle-url <url>` beim Aufruf)

### Installer-Optionen

```bash
curl -fsSL https://<DEINE-SERVER-URL>/install.sh | sudo bash -s -- --port 8080 --https-port 3443
```

- `--port <port>`: HTTP-/WebSocket-Port (Standard: `3000`)
- `--https-port <port>`: Nativer HTTPS-Port für Web Serial / Web Bluetooth (Standard: `3443`, `0` = aus)
- `--admin-password <passwort>`: Admin-Passwort (>= 10 Zeichen) vorab setzen (sonst Ersteinrichtung im Browser)
- `--bundle-url <url>`: Direktes Tarball-Paket statt GitHub-Klon laden
- `--update`: Dienst stoppen, konsistentes SQLite-WAL-Backup unter `/var/backups/smarthome` erstellen und Installation aktualisieren (Konfiguration & Daten bleiben erhalten)
- `--backup`: Nur Backup von Datenverzeichnis (inkl. WAL-Checkpoint) und Konfigurationsdatei erstellen
- `--no-service`: Ohne `systemd`-Dienst installieren
- `--uninstall` / `--purge`: Dienst und Programmdateien (mit `--purge` inkl. Daten) entfernen

## Docker & Docker Compose

```bash
docker compose up -d --build
```

Optionale Profile in `docker-compose.yml`:
- **Mit lokalem MQTT-Broker (Mosquitto)**: `docker compose --profile mqtt up -d`
- **Mit Caddy-TLS-Reverse-Proxy**: `docker compose --profile proxy up -d` (proxyt im Docker-Netz auf `smarthome:3000`; für Host-Betrieb `SMARTHOME_UPSTREAM=127.0.0.1:3000` setzen)
- **Mit Linux-Bluetooth/BLE (Host-Netzwerk + D-Bus)**: `docker compose --profile ble up -d`
- **USB-/Serial-Passthrough**: In `docker-compose.yml` unter `devices:` z. B. `/dev/ttyUSB0:/dev/ttyUSB0` aktivieren
- **Zeitzone**: Über `TZ=Europe/Berlin` (Standard) steuerbar

## HTTPS für Web Bluetooth & Web Serial

Browser erlauben `navigator.bluetooth` und `navigator.serial` ausschließlich in sicheren Kontexten (`https://` oder `http://localhost`).
- **Direkt im LAN**: Port `3443` nutzt das automatisch erzeugte Zertifikat (`SMARTHOME_TLS_CERT` / `SMARTHOME_TLS_KEY`).
- **Hinter einem Reverse Proxy**: Verwende `deploy/Caddyfile.example` oder `deploy/nginx.conf.example` inklusive WebSocket-Upgrade (`/ws/ui`, `/ws/device`) und deaktiviertem Buffering für SSE (`/api/admin/stream`). Setze dabei `SMARTHOME_TRUST_PROXY=1`.

## Dokumentation

- [Architektur, Sicherheit, APIs & Protokolle](docs/ARCHITECTURE.md)
- [Hardware-Boards, Bündel-Typen, Sensortreiber & OTA](docs/HARDWARE.md)
