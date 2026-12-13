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
- Node.js 22 LTS (falls nicht vorhanden) und `NODE_ENV=production`
- Kopie aller Programmdateien inkl. `shared/` und `deploy/` nach `/opt/smarthome`
- Persistente Konfiguration in `/etc/smarthome/smarthome.env` und Datenverzeichnis `/var/lib/smarthome`
- Selbstsigniertes TLS-Zertifikat (`openssl`) unter `/var/lib/smarthome/tls/` für HTTPS auf Port `3443` (erforderlich für Web Bluetooth & Web Serial im LAN)
- `systemd`-Dienst (`smarthome.service`), `logrotate`-Regel und Health-Check auf `/api/health`

### Installer-Optionen

```bash
curl -fsSL https://<DEINE-SERVER-URL>/install.sh | sudo bash -s -- --port 8080 --https-port 3443
```

- `--port <port>`: HTTP-/WebSocket-Port (Standard: `3000`)
- `--https-port <port>`: Nativer HTTPS-Port für Web Serial / Web Bluetooth (Standard: `3443`, `0` = aus)
- `--admin-password <passwort>`: Admin-Passwort (>= 10 Zeichen) vorab setzen (sonst Ersteinrichtung im Browser)
- `--update`: Bestehende Installation inkl. Vorab-Backup unter `/var/backups/smarthome` aktualisieren (Konfiguration & Daten bleiben erhalten)
- `--backup`: Nur Backup von Datenverzeichnis und `.env` erstellen
- `--no-service`: Ohne `systemd`-Dienst installieren
- `--uninstall` / `--purge`: Dienst und Programmdateien (mit `--purge` inkl. Daten) entfernen

## Docker & Docker Compose

```bash
docker compose up -d --build
```

Optionale Profile in `docker-compose.yml`:
- **Mit lokalem MQTT-Broker (Mosquitto)**: `docker compose --profile mqtt up -d`
- **Mit Caddy-TLS-Reverse-Proxy**: `docker compose --profile proxy up -d` (Vorlagen unter `deploy/Caddyfile.example` und `deploy/nginx.conf.example`)

## HTTPS für Web Bluetooth & Web Serial

Browser erlauben `navigator.bluetooth` und `navigator.serial` ausschließlich in sicheren Kontexten (`https://` oder `http://localhost`).
- **Direkt im LAN**: Port `3443` nutzt das automatisch erzeugte Zertifikat (`SMARTHOME_TLS_CERT` / `SMARTHOME_TLS_KEY`).
- **Hinter einem Reverse Proxy**: Verwende `deploy/Caddyfile.example` oder `deploy/nginx.conf.example` inklusive WebSocket-Upgrade (`/ws/ui`, `/ws/device`) und deaktiviertem Buffering für SSE (`/api/admin/stream`).

## Dokumentation

- [Architektur, Sicherheit, APIs & Protokolle](docs/ARCHITECTURE.md)
- [Hardware-Boards, Bündel-Typen, Sensortreiber & OTA](docs/HARDWARE.md)
