# Architektur & Sicherheit

## 1. Datenhaltung & Verschlüsselung

- **SQLite (`server/db.ts`, `node:sqlite`)**: Persistiert Konfiguration, Sessions, Benutzer, Gruppen, Geräte, Sensor-Messwerte (`sensor_readings`), Automationsregeln, globale Szenen, Benachrichtigungs-Logs, Audit-Logs und OTA-Artefakte im Datenverzeichnis (`SMARTHOME_DATA_DIR/smarthome.db`).
- **SecretVault (`server/crypto.ts`)**: Sensible Zugangsdaten (WLAN-Passwörter, MQTT-Passwörter, SMTP-Passwörter, Telegram-Bot-Tokens, Geräte-Secrets, VAPID-Private-Keys) werden mit **AES-256-GCM** verschlüsselt gespeichert (`SMARTHOME_SECRET_KEY` oder generierter Schlüssel unter `<DATA_DIR>/secret.key` mit Modus `0600`). Bestehende Klartext-WLAN-Passwörter werden beim Laden automatisch migriert.
- **Backup & Restore**: Über `/api/admin/backup` wird ein JSON-Export inkl. SHA-256-Prüfsumme erstellt und bei `/api/admin/restore` vor dem Import gegen die Prüfsumme validiert.

## 2. Authentifizierung, Sessions & Security-Header

- **Cookies & CSRF**: Nach `/api/setup` oder `/api/login` wird ein `HttpOnly; SameSite=Lax`-Session-Cookie (`smarthome_session`, bei HTTPS zusätzlich `Secure`) gesetzt. Zustandsverändernde Anfragen (`POST`, `PUT`, `PATCH`, `DELETE`) erfordern zusätzlich den Header `X-CSRF-Token`.
- **Keine URL-Tokens / kein `sessionStorage`**: Weder WebSocket (`/ws/ui`) noch SSE (`/api/admin/stream`) akzeptieren Tokens in Query-Parametern. Das Frontend nutzt ausschließlich Same-Origin-Cookies plus `X-CSRF-Token` im Arbeitsspeicher.
- **Security-Header**: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`. Auf `X-Frame-Options` wird bewusst verzichtet, damit eingebettete Vorschau-Umgebungen funktionieren.
- **Rate-Limiting & SSRF-Schutz**: Login-Rate-Limiter pro IP/Benutzer (`429 Too Many Requests`), Audit-Logging aller sicherheitsrelevanten Ereignisse sowie Outbound-URL-Prüfung (`server/protocols/net-guard.ts`) gegen Cloud-Metadaten-IPs (`169.254.169.254`, Link-Local, Loopback-Missbrauch).

## 3. Kommunikationsmodule (`server/comms.ts`, `server/protocols/`)

| Protokoll | Implementierung | Besonderheiten |
|---|---|---|
| **MQTT** | `server/protocols/mqtt-client.ts` | Reiner Node-TLS/TCP MQTT-3.1.1-Client (`CONNECT`, Auth, TLS, LWT, Reconnect, Topic-Publish/Subscribe, Home-Assistant-Discovery unter `homeassistant/+/+/config`) |
| **HTTP / HTTPS** | `server/protocols/http-transport.ts` | Echte `fetch`-Requests inkl. Antwortstatus- und JSON-Auswertung, Auth-Header und SSRF-Schutz; TCP-Erreichbarkeitschecks werden niemals als ausgeführter Schaltbefehl gewertet |
| **WebSocket** | `server/index.ts` (`/ws/device`, `/ws/ui`) | Echtzeit-Gerätesteuerung, Sensor-Telemetrie und UI-Live-Updates |
| **Bluetooth LE** | `server/ble.ts` & Browser Web Bluetooth | Linux `bluetoothctl` + Web Bluetooth GATT / BLE-HID-Scan mit Live-RSSI |
| **USB / Serial** | `server/protocols/serial-transport.ts` & Web Serial | Echte serielle Port-Erkennung & JSON/Text-Befehlstransfer mit sauberer Fehlerdiagnose bei fehlender Hardware |

## 4. Automationen, Szenen, Favoriten & Benachrichtigungen

- **Automations-Engine (`server/automations.ts`)**: Schwellwert-Regeln (inkl. Hysterese & Cooldown), Wochen-Zeitpläne, NOAA-Sonnenaufgang/-untergang nach Breiten-/Längengrad, gerätebasierte Event-Trigger und globale Szenen.
- **Benachrichtigungen (`server/notifications.ts`)**: Web Push (VAPID P-256 + RFC 8291 AES-128-GCM Verschlüsselung), Telegram Bot API und SMTP-E-Mail-Versand (StartTLS / TLS).
- **Drittanbieter-Assistent (`server/integrations.ts`)**: Erkennung und Import für Shelly Gen1/Gen2, Tasmota, WLED, ESPHome, Sonoff DIY und Zigbee2MQTT (über MQTT-Bridge).

## 5. PWA & Mehrsprachigkeit

- **PWA**: `public/manifest.webmanifest`, `public/sw.js` (App-Shell-Cache, Network-Only für `/api/*` und `/ws/*`, Web-Push-Listener), generierte PNG/ICO/SVG-Icons, Offline-Banner und Install-Button (`beforeinstallprompt` + iOS-Anleitung).
- **i18n (`public/i18n.js`)**: Umschaltung zwischen Deutsch (`de`) und Englisch (`en`), lokal gespeichert unter `localStorage["sh_lang"]`.
