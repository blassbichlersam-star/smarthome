# Macropad Studio – Abschlussbericht der Überarbeitung

## Kurzfassung
Die Macropad-App (`macropad-app/`) sowie die zugehörigen Engine-Module (`server/macropad.ts`, `server/macropad-engine.ts`) wurden umfassend überarbeitet, abgesichert, visuell modernisiert und automatisiert getestet. Die SmartHome-Website (`public/`, `server/index.ts`) blieb vollständig unangetastet.

## Status je Etappe

| Etappe | Thema | Status | Umsetzung / Ergebnis |
|---|---|---|---|
| 0 | Analyse & Baseline | Erledigt | `docs/MACROPAD-ANALYSE.md`, Baseline `npm run lint` OK, `108/108` Tests grün |
| 1 | Sicherheit (`/api/*`) | Neu gebaut | `createMacropadSecurityMiddleware` in `macropad-app/server.ts`: prüft `Host` (`127.0.0.1`, `localhost`, `::1`, optional `MACROPAD_HOST`) und blockiert fremde `Origin`-Header bei `POST/PUT/PATCH/DELETE` mit HTTP `403`. Fehlender `Origin` (z. B. `main.ts`, Tests) bleibt erlaubt. |
| 2 | Hardware-Layout 8 Tasten + Drehgeber (3×3) | Neu gebaut | `createStandard8KeyEncoderPreset()` in `server/macropad.ts`, `createStarterProject()` in `macropad-app/server.ts` und Standard-Assistent in `macropad-app/public/app.js`: Zeile 1 `Key 1 | Key 2 | Drehgeber`, Zeile 2 `Key 3 | Key 4 | Key 5`, Zeile 3 `Key 6 | Key 7 | Key 8`. Legacy-3×2-Projekte laden fehlerfrei mit Migration/Standardwerten. |
| 3 | Funktionskatalog & Picker | Neu gebaut | Zentraler `FUNCTION_CATALOG` (38 Funktionen) in `macropad-app/public/studio-enhancements.js` mit Kategorie-Dialog, Suche, Eingabeart-Filter, Favoriten & Zuletzt genutzt (`localStorage`). Paritätstest prüft, dass jede Katalog-ID einen echten Handler in `server/macropad-engine.ts` besitzt. |
| 4 | Flow-Restart-Modi & Abbruch | Neu gebaut | `flow_restart_mode` (`parallel`, `ignore`, `cancel_restart`), `flow_variable_scope` (`shared`, `local`), `AbortController` für sofortigen Abbruch von Delays/Szenen, `bindingRuns`-Tracking sowie garantiertes Bereinigen von `runningMacros` nach jedem Abschluss (`recentRuns` für Verlauf). |
| 5 | Szenen (`wait_for_scene`) | Neu gebaut | `wait_for_scene` (Standard `true`): bei `false` startet die Szene nicht-blockierend im Hintergrund, ist an das `AbortSignal` des Runs gebunden und protokolliert Fehler in `errorLog` (`source: "scene_background"`). |
| 6 | Fehlerfarbe & CIEDE2000-Sperre | Neu gebaut | Globales `status_leds.error_color` (Standard `#ef4444`) mit Wahrnehmungsdistanz `deltaECiede2000` (Schwelle `18`), WCAG-Kontrastberechnung, Sperr-Badges, Live-Warnung + „Vorschlag übernehmen“ ohne stilles Überschreiben bestehender Profilfarben. Firmware-Export (`errRgb`) nutzt `error_color`. |
| 7 | Tastenkürzel & Auto-Entwurf | Neu gebaut | `Strg/Cmd+K`, `Strg/Cmd+S`, `Strg/Cmd+Z`, `Strg+Y`/`Shift+Z`, `Strg/Cmd+D`, `Entf` (mit Rückfrage), Pfeiltasten, `?`-Hilfedialog (deaktiviert in Eingabefeldern & Hotkey-Recorder). Debounced lokaler Auto-Entwurf (2 s, `localStorage` mit Try/Catch & Größenlimit), Wiederherstellen/Verwerfen-Banner. |
| 8 | Logs, SSE-Live-Stream & Probleme | Neu gebaut | SSE-Endpunkt `GET /api/runtime/stream` mit Live-Tasten-Puls, Fehler-Badge in der Navigation & Fallback-Status. Klickbares Probleme-Panel unter der Validierungsleiste markiert fehlerhafte Tasten direkt auf dem Pad. |
| 9 | Befehlspalette (`Strg+K`) | Neu gebaut | Fuzzy-Suche über Bereiche, Tasten, Profile, Befehle und alle 38 Funktionen des Katalogs. |
| 10 | Design-Überarbeitung (D1–D10) | Überarbeitet | Token-konforme Anpassung (`shared/tokens.css`-Variablen in Hell/Dunkel), einzeiliger Header (`1440×900` ohne Abschneiden), runde Keycaps & taktiler Drehgeber-Ring, Legenden-`ⓘ`-Popover, Statusleiste unten, Dichte-Switch (`kompakt`/`bequem`), optionales Gaming/RGB-Theme, einklappbare Navigation (`64px`), Mobilansicht `<=680px` mit 3-Spalten-Pad und Bottom-Tab-Bar (`>=44px`). |
| 11 | i18n (DE/EN) & A11y | Neu gebaut | Standard `de` (umschaltbar auf `en` über `⋯`-Menü oder `Strg+K`, persistent), `Intl`-Formatierung, Skip-Link, `:focus-visible`, `aria-live`, Focus-Trap & Fokus-Rückkehr in Dialogen, `prefers-reduced-motion`. |
| Flash | Firmware-Flashing geprüft & behoben | Behoben | (1) `writeFirmwareCompanionFiles()` in `macropad-app/firmware-helper.ts` schreibt optionale Begleitdateien sicher (mit Path-Traversal- und Absolutpfad-Schutz) für PlatformIO & arduino-cli. (2) Flash-Polling in `macropad-app/public/app.js` aktualisiert Log & Fortschrittsbalken in-place statt destruktivem `renderModal()`. (3) Validierungsfehler blockieren den Upload, Warnungen erlauben ihn. |

## Geänderte / neue Dateien
- `server/macropad.ts`
- `server/macropad-engine.ts`
- `macropad-app/firmware-helper.ts`
- `macropad-app/server.ts`
- `macropad-app/public/index.html`
- `macropad-app/public/app.js`
- `macropad-app/public/style.css`
- `macropad-app/public/studio-enhancements.js` (neu)
- `tests/macropad-overhaul-backend.test.ts` (neu)
- `tests/macropad-catalog-and-ui.test.ts` (neu)
- `docs/MACROPAD-ANALYSE.md` & `docs/MACROPAD-BERICHT.md` (neu)

## Bekannte Grenzen & Hardware-Hinweise
- **Live-Events von physischer Hardware**: Physische ESP32-Tastendrücke erreichen Macropad Studio nur über die USB-Serial-Live-Brücke (Windows/Desktop) oder den SmartHome-WebSocket. Im reinen Browser-/Simulator-Betrieb werden Live-Events aus den Engine-Runs und Simulationen per SSE gestreamt.
- **SmartHome-Verbindung in Standalone-Vorschau**: Wenn kein authentifizierter SmartHome-Server unter `http://127.0.0.1:3000` läuft, liefert der optionale Background-Reconnect `/api/smarthome/connect` erwartungsgemäß HTTP `403`.
- **Physischer ESP32-Flash**: Ohne angeschlossene ESP32-Hardware konnten Kompilierungspfad, Begleitdatei-Schreiber, Validierungsschranken und UI-Polling verifiziert werden; ein echter USB-Upload sollte abschließend am physischen Board geprüft werden.

## Visuelle Prüfung (Playwright)
- Desktop `1440×900` (Hell & Dunkel): Kein horizontaler Überlauf (`scrollW=1440, clientW=1440`), einzeiliger Header mit sichtbarem `Firmware flashen`-Button, 3×3-Standardlayout (`Key 1–8` + `Drehgeber`), saubere Kontraste in Befehlspalette und Funktions-Picker.
- Mobil `390×844`: Kein horizontaler Überlauf (`scrollW=390, clientW=390`), 3-Spalten-Raster (`110.6px × 3`) und Bottom-Tab-Bar (`Pad | Flows | LEDs | Live`).
- Während der Prüfung entdeckte & behobene Punkte: fehlende Dark-Mode-Tokens in Overlays (`tokens.css`-Variablen übernommen), Header-Clipping bei `1440px`, Default-Sprache `en` statt `de`, Drehgeber-Text/Badge-Überlauf und Mobile-2-Spalten-Spezifität.
