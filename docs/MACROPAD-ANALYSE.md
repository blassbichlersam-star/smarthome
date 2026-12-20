# Macropad Studio – Analyse & Ist-Stand (Etappe 0)

Stand: 2026-12-20  
Baseline: `npm run lint` (`tsc --noEmit`) **OK** · `npm test` **108/108 bestanden** (0 fehlgeschlagen)

## 1. Projektstruktur (relevanter Geltungsbereich)

| Datei | Zeilen | Aufgabe |
| --- | --- | --- |
| `macropad-app/main.ts` | 201 | Desktop-Starter (Port 3010, Health-Probe, Shutdown-Ersatz älterer Instanzen) |
| `macropad-app/server.ts` | 3.355 | Lokale Express-API, Persistenz, SmartHome-Proxy, Flash-Pipeline (PlatformIO/arduino-cli), BLE/Serial-Helfer |
| `macropad-app/firmware-helper.ts` | 288 | ESP32-Core-Check (3.x statt 4.x), Bibliotheksprüfung, Fehlerformatierung, Timeouts |
| `macropad-app/ble-reconnect.ts` | 404 | BLE Auto-Reconnect-Zustandslogik |
| `macropad-app/public/index.html` | 142 | App-Shell (Header, Sidebar, Pad-Canvas, Inspector, Studio-View, Modal, Toast) |
| `macropad-app/public/app.js` | 9.543 | Haupt-UI, `ACTION_GROUPS`, Hardware/Flash-Modals, Setup-Assistent, Keybindings |
| `macropad-app/public/studio-modules.js` | 3.791 | Undo/Redo (30 Schritte), Übersicht, Flow-Editor, LED-Gruppen, Profile/Ebenen/Versionen, Automation, Simulator |
| `macropad-app/public/style.css` | 1.765 | Eigenes Stylesheet (baut auf `shared/tokens.css` auf) |
| `server/macropad.ts` | 2.058 | Gemeinsames Datenmodell, Normalisierung, Validierung (`validateMacropadConfig`), Status-LED-Vorschau |
| `server/macropad-engine.ts` | 2.786 | Laufzeit-Engine, `MacroRuntimeCoordinator`, Flow-Ausführung, Simulator, Protokoll/Fehler/Befehle |
| `shared/tokens.css` | 282 | Gemeinsame Design-Tokens (für Website & Macropad – nur additiv erweitern) |

## 2. Verifizierter Ist-Stand (vorhanden / teilweise / fehlt)

| Bereich | Status | Befund |
| --- | --- | --- |
| API-Sicherheit (Origin/Host) | **fehlt** | Keine Host-/Origin-Prüfung auf `/api/*` in `macropad-app/server.ts`. |
| Standard-Macropad (8 Tasten + Drehgeber) | **teilweise** | `createStarterProject()` und Setup-Assistent erzeugen 3×2 (5 Tasten + Drehgeber). Raster (bis 8×6), freies Layout und `kind: "encoder"` existieren. |
| Funktionsauswahl mit Kategorien | **fehlt** | Natives `<select>` mit `<optgroup>` (`ACTION_GROUPS` in `app.js`). Nur `encoderOnly` filtert grob; kein Suchfeld, keine Beschreibungen, keine Favoriten/Zuletzt-verwendet. „+ Aktion hinzufügen“ legt sofort eine Regel an. |
| Flow-Neustartverhalten | **fehlt** | Jeder Lauf erzeugt eine neue `run_id` ohne Instanz-Tracking pro Binding. Pause/Fortsetzen/Stop existieren (`controlMacroRun`), Stop ist jedoch rein kooperativ ohne `AbortSignal` für `waitGateAndDelay`, HTTP oder Szenen. |
| Szenen-Warteoption | **fehlt** | `executeStepLike()` wartet bei `scene` / `scene_activate` immer mit `await`. Kein `wait_for_scene`-Schalter. |
| Fehlerfarbe & Profilfarben | **teilweise** | `error_color` (Standard `#ef4444`) existiert in `server/macropad.ts`, `macropad-app/server.ts`, `app.js`. Keine CIEDE2000-Farbsperre für zu ähnliche Profilfarben, keine Warnung/Ersatzvorschlag, keine Kontrastprüfung. |
| Tastenkürzel & Auto-Entwurf | **teilweise** | `undo()`/`redo()` (30 Schritte) und `Strg+S`/`Esc` vorhanden. Es fehlen globale Kürzel (`Strg+Z`, `Strg+Y`, `Entf`, `Strg+D`, Pfeiltasten, `?`) und lokaler Auto-Entwurf in `localStorage`. |
| Protokoll / Live-Stream / Problemliste | **teilweise** | Endpunkte `/api/runtime/history`, `/errors`, `/commands` und `/api/macropads/:id/validate` existieren, aber ohne eigene Protokoll-UI, ohne SSE-Stream (`/api/runtime/stream`) und ohne klickbare Problemliste mit Sprung zur Taste. |
| Befehlspalette (`Strg+K`) | **fehlt** | Nicht vorhanden. |
| Design-Überarbeitung (Tokens/Kopfzeile/Gerät/Mobil) | **teilweise** | Grundlayout und Dark Mode existieren; jedoch volle `topbar` mit vielen Einzelbuttons, eckige Tasten mit Badges, Pin-Details im Pad, kein Dichte-/Kompaktmodus, kein mobiles Bottom-Sheet. |
| i18n & Barrierefreiheit | **teilweise** | Grundlegende `aria-*`-Attribute vorhanden; Texte fest Deutsch, Datums-/Zahlenformate fest `de-DE`, keine Fokus-Falle in allen Modals. |
| Firmware-Flashing | **vorhanden (Verbesserungen nötig)** | Endpunkte `/api/macropads/:id/firmware`, `/api/macropads/:id/upload`, `/api/macropads/flash-jobs/:jobId`, `/cancel`, `/api/serial/ports`, `/api/esp32/bootstrap` vorhanden. |

## 3. Identifizierte Fehler & Risiken

1. **Sicherheit (`macropad-app/server.ts`)**: Fremde Websites können theoretisch lokale `POST /api/*`-Anfragen absenden (CSRF/DNS-Rebinding), da weder `Host` noch `Origin` geprüft werden.
2. **Flow-Stop & hängende Awaits (`server/macropad-engine.ts`)**: `waitGateAndDelay`, `executeScene` und parallele Zweige akzeptieren kein `AbortSignal`. Ein laufendes Delay oder eine hängende Szene blockiert den Abbruch.
3. **Verwaiste Läufe bei Fehlern**: Es fehlt eine zentrale Binding→`run_ids`-Verfolgung mit garantiertem Abschluss (`completed`/`failed`/`stopped`) und Bereinigung aus `runningMacros`.
4. **Flashing-Robustheit (`macropad-app/server.ts`, `macropad-app/public/app.js`)**:
   - Zusätzliche generierte Modul-Dateien aus `files.files` werden beim `arduino-cli`-Compile im Temp-Verzeichnis nicht mitgeschrieben (nur `macropad_fw.ino`).
   - Im Flash-Modal wird während des Pollings alle 450 ms `renderModal()` aufgerufen, wodurch Log-Scrollposition und Fokus verloren gehen.
   - `POST /api/macropads/:id/upload` muss bei Validierungsfehlern sauber blockieren (Warnungen bleiben erlaubt).
   - Fehlerfarbe `error_color` muss durchgängig bis in die Firmware-Konfiguration fließen.
5. **Hardware-Rückmeldung (Live-Anzeige)**: Physische Geräte melden Tastendrücke nur über die USB-Serial-Bridge (Windows) bzw. WebSocket/SmartHome; im reinen Browser-/Offline-Betrieb liefert die Engine Simulator- und Laufzeitereignisse (im Bericht explizit zu kennzeichnen).
