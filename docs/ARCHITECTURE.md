# Architektur & Sicherheit

## 1. Datenhaltung & Verschlüsselung

- **SQLite (`server/db.ts`, `node:sqlite`)**: Persistiert Konfiguration, Sessions, Benutzer, Gruppen, Geräte, Sensor-Messwerte (`sensor_readings`), Automationsregeln, globale Szenen, Benachrichtigungs-Logs, Audit-Logs und OTA-Artefakte im Datenverzeichnis (`SMARTHOME_DATA_DIR/smarthome-production.sqlite`).
- **SecretVault (`server/crypto.ts`)**: Sensible Zugangsdaten (WLAN-Passwörter, MQTT-Passwörter, SMTP-Passwörter, Telegram-Bot-Tokens, Geräte-Secrets, VAPID-Private-Keys) werden mit **AES-256-GCM** verschlüsselt gespeichert (`SMARTHOME_SECRET_KEY` oder generierter Schlüssel unter `<DATA_DIR>/.secret.key` mit Modus `0600`). Bestehende Klartext-WLAN-Passwörter werden beim Laden automatisch migriert; bei falschem/fehlendem Schlüssel wird beim Start eine explizite `[VAULT-FEHLER]`-Diagnose ausgegeben statt Geheimnisse still zu ignorieren. Für Umzug und Key-Management muss `<DATA_DIR>/.secret.key` (bzw. `SMARTHOME_SECRET_KEY`) zusammen mit Backups gesichert werden.
- **Backup & Restore (v3)**: Über `/api/admin/backup` wird ein versionierter JSON-Export (`version: 3`) aller Einstellungen sowie aller 11 SQLite-Tabellen (`automations`, `automation_runs`, `scenes`, `favorites`, `push_subscriptions`, `notifications_log`, `firmware_releases`, `ota_jobs`, `sensor_history`, `energy_readings`, `audit_logs`) inklusive verpflichtender `checksum_sha256`, `vault_key_fingerprint` und verschlüsseltem `vault_canary` erstellt. `/api/admin/restore` verifiziert Prüfsumme und SecretVault-Canary vorab und importiert alle Tabellen atomar in einer SQLite-Transaktion (`BEGIN IMMEDIATE ... PRAGMA integrity_check ... COMMIT`) mit vollständigem Rollback bei Fehlern.

## 2. Authentifizierung, Sessions & Security-Header

- **Cookies & CSRF**: Nach `/api/setup` oder `/api/login` wird ein `HttpOnly; SameSite=Lax`-Session-Cookie (`sid`, bei HTTPS `SameSite=None; Secure; Partitioned`) gesetzt. Zustandsverändernde Anfragen (`POST`, `PUT`, `PATCH`, `DELETE`) erfordern zusätzlich den Header `X-CSRF-Token`.
- **Keine URL-Tokens / kein `sessionStorage`**: Weder WebSocket (`/ws/ui`) noch SSE (`/api/admin/stream`) akzeptieren Tokens in Query-Parametern. Das Frontend nutzt ausschließlich Same-Origin-Cookies plus `X-CSRF-Token` im Arbeitsspeicher.
- **Security-Header**: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`. Auf `X-Frame-Options` wird bewusst verzichtet, damit eingebettete Vorschau-Umgebungen funktionieren. `Strict-Transport-Security` wird nur bei expliziter Aktivierung (`SMARTHOME_HSTS_ENABLED=1`) über eine vertrauenswürdige Domain-HTTPS-Verbindung gesendet.
- **Rate-Limiting & SSRF-Schutz**: Login-Rate-Limiter getrennt pro IP und `(Benutzer, IP)` (`429 Too Many Requests`) mit explizitem `SMARTHOME_TRUST_PROXY`-Schalter, vollständiges Audit-Logging sowie Outbound-URL-Prüfung (`server/protocols/net-guard.ts`) inklusive IPv4-mapped IPv6-, ULA-, DNS-Rebinding- und Redirect-Schutz.

## 3. Kommunikationsmodule (`server/comms.ts`, `server/protocols/`)

| Protokoll | Implementierung | Besonderheiten |
|---|---|---|
| **MQTT** | `server/protocols/mqtt-client.ts` | Reiner Node-TLS/TCP MQTT-3.1.1-Client (`CONNECT`, Auth, TLS, LWT, Reconnect, Topic-Publish/Subscribe, Home-Assistant-Discovery unter `homeassistant/+/+/config`) |
| **HTTP / HTTPS** | `server/protocols/http-transport.ts` | Echte `fetch`-Requests inkl. Antwortstatus- und JSON-Auswertung, Auth-Header und SSRF-Schutz; TCP-Erreichbarkeitschecks werden niemals als ausgeführter Schaltbefehl gewertet |
| **WebSocket** | `server/index.ts` (`/ws/device`, `/ws/ui`) | Echtzeit-Gerätesteuerung, Sensor-Telemetrie und UI-Live-Updates |
| **Bluetooth LE** | `server/ble.ts` & Browser Web Bluetooth | Linux `bluetoothctl` + Web Bluetooth GATT / BLE-HID-Scan mit Live-RSSI |
| **USB / Serial** | `server/protocols/serial-transport.ts` & Web Serial | Echte serielle Port-Erkennung & JSON/Text-Befehlstransfer mit sauberer Fehlerdiagnose bei fehlender Hardware |

## 4. Automationen, Szenen, Favoriten & Benachrichtigungen

- **Automations-Engine (`server/automations.ts`)**: Schwellwert-Regeln (inkl. Hysterese & Cooldown), Wochen-Zeitpläne, NOAA-Sonnenaufgang/-untergang nach Breiten-/Längengrad sowie IANA-Zeitzone (`location_timezone`, Sommer-/Winterzeit-sicher inkl. Deduplizierung bei Zeitumstellung und Mitternacht-überschreitenden `time_window`-Fenstern), gerätebasierte Event-Trigger und globale Szenen.
- **Benachrichtigungen (`server/notifications.ts`)**: Web Push (VAPID P-256 + RFC 8291 AES-128-GCM Verschlüsselung), Telegram Bot API und SMTP-E-Mail-Versand (StartTLS / TLS).
- **Drittanbieter-Assistent (`server/integrations.ts`)**: Erkennung und Import für Shelly Gen1/Gen2, Tasmota, WLED, ESPHome, Sonoff DIY und Zigbee2MQTT (über MQTT-Bridge).
- **Vollständiges Audit-Logging**: Benutzer-, Gruppen-, Geräte-, Pin-, Bundle-, Einstellungs-, Solar-, MQTT-, Benachrichtigungs-, Backup/Restore- sowie OTA-Release-/Job-Aktionen werden revisionssicher in `audit_logs` protokolliert (ohne Klartext-Secrets).

## 5. PWA & Mehrsprachigkeit

- **PWA**: `public/manifest.webmanifest`, `public/sw.js` (`smarthome-shell-v8`, Network-First mit Offline-Fallback für HTML/JS/CSS, Network-Only für `/api/*` und `/ws/*`, Web-Push-Listener mit Same-Origin-Zielnavigation), generierte PNG/ICO/SVG-Icons, Offline-Banner und Install-Button (`beforeinstallprompt` + iOS-Anleitung).
- **i18n (`public/i18n.js`)**: Umschaltung zwischen Deutsch (`de`) und Englisch (`en`), lokal gespeichert unter `localStorage["sh_lang"]`.

## 6. Schichtarchitektur, Erweiterungspunkte & Automatisierte Regeln

### Schichten & Abhängigkeitsrichtung

```
shared/                  (reine, framework-freie Hilfsmodule ohne Rückwärtsabhängigkeit)
server/core/             (Pluginsystem & Lifecycle-Verträge, unabhängig von Store/DB)
server/protocols/        (Protokoll-Adapter & TransportRegistry, nur über protocols/types.ts)
server/macropad-types.ts (reine Macropad-Typen & Encoder-Normalisierung, bricht builder-Zyklus)
server/routes/           (eigenständige Express-Routenmodule mit expliziter Dependency Injection)
server/index.ts          (Composition Root: führt Module, Registries und Server zusammen)
```

### Erweiterungspunkte (Open/Closed)

| Bereich | Einstiegspunkt | So wird eine Erweiterung integriert |
|---|---|---|
| **Neues Geräteprotokoll** | `server/protocols/registry.ts` (`TransportRegistry`) | `DeviceTransportAdapter` in `server/protocols/` erstellen und via `comms.transports.register(adapter)` registrieren – ohne Änderungen an `server/comms.ts` oder `server/store.ts`. Standard-Adapter (`mqtt`, `http`, `serial`) liegen in `server/protocols/builtin-adapters.ts`. |
| **Neues BLE-Geräteprofil** | `server/ble.ts` (`registerBlePlugin`) | `BlePlugin` inkl. optionaler `matchNameHints` über `registerBlePlugin()` anmelden (Abmeldung via `unregisterBlePlugin()`, `generic_gatt` bleibt als Fallback geschützt). |
| **Neue Drittanbieter-Integration** | `server/integrations.ts` (`registerIntegrationAdapter`) | `ThirdPartyIntegrationAdapter` mit `ecosystem`, `catalog`, `probePaths` und optionalem `parseResponse` registrieren. `/api/integrations/catalog` liest dynamisch über `listIntegrationCatalog()`. |
| **Neuer Sensor-Treiber** | `server/sensors.ts` (`registerSensorDriver`) | `SensorDriver` registrieren; `decodeSensorReading()` nutzt den Treiber sofort ohne Anpassung anderer Module. |
| **Neues SmartHome-Plugin** | `server/core/plugin-registry.ts` (`PluginRegistry`) | `SmartHomePlugin` (`id`, `name`, `version`, optional `init`, `dispose`) registrieren. Initialisierung und Bereinigung laufen fehlerisoliert; `disposeAll()` erfolgt in umgekehrter Registrierungsreihenfolge. |
| **Neues Routenmodul** | `server/routes/*.ts` | Exportiert `register<Name>Routes(app, deps)` mit explizitem Dependency-Injection-Interface und ohne direkte `store.db`-Zugriffe oder Querimporte zu anderen Routenmodulen. |

### Automatisierte Architekturregeln (`tests/architecture-deps.test.ts`)

Die folgenden Regeln werden bei jedem `npm test` und in der CI automatisch geprüft:

1. **Keine zyklischen Abhängigkeiten** in `server/`, `macropad-app/` und `shared/`.
2. **Keine Rückwärtsabhängigkeit** von `server/` nach `macropad-app/`.
3. **Unabhängige Protokollschicht**: `server/protocols/` importiert weder `server/store.ts`, `server/db.ts` noch `server/index.ts`.
4. **Unabhängige Kernverträge**: `server/core/` importiert weder `server/store.ts`, `server/db.ts` noch `server/index.ts`.
5. **Reine `shared/`-Module**: keine Aufwärtsimporte in `server/` oder `macropad-app/`.
6. **Isolierte Routenmodule**: `server/routes/*` importieren weder `server/index.ts` noch andere Module unter `server/routes/`.
7. **Kein direkter `store.db`-Zugriff** in den entkoppelten Routenmodulen (`scenes.ts`, `notifications.ts`, `integrations.ts`, `devices.ts`, `automations.ts`, `ble.ts`).
8. **Zentrale SQLite-Kapselung**: nur `server/db.ts` importiert `node:sqlite` direkt.

### Bekannte verbleibende technische Schulden

- `server/index.ts` wurde nach der Extraktion von `admin-settings`, `macropad-plugin`, `scenes`, `notifications`, `integrations`, `devices`, `ble` und `automations` auf ~8.004 Zeilen reduziert, enthält aber noch weitere Domänen (`flasher`, `ota`, `flows`, `mqtt`, `auth`/`users`/`groups`, Macropad-Studio-Endpunkte).
- Unter den bereits zuvor extrahierten Modulen enthält `server/routes/admin-settings.ts` noch 3 direkte `store.db.appendAudit(...)`-Aufrufe, und `server/routes/macropad-plugin.ts` sowie `admin-settings.ts` erhalten noch das vollständige `Store`-Objekt statt schmaler DI-Interfaces. Für `automations.ts` wurde mit `AutomationRepository` ein schmales Interface eingeführt; `devices.ts` und `ble.ts` nutzen schmale Funktions-/Map-Abhängigkeiten ohne `store.db`.
- Bestehende direkte `store.db`-Zugriffe in Alt-Handlern von `server/index.ts` sollten künftig schrittweise gekapselt werden.
- Health-Checks und WebSocket-/BLE-Sonderpfade in `server/comms.ts` lassen sich in einem nächsten Schritt ebenfalls über Adapter-Hooks verallgemeinern.

