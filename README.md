# Smarthome

Smart-Home-Zentrale mit Gruppen-Dashboards, Bündeln, Rechteverwaltung, ESP32/Arduino/Pico/STM32-Platineneditor und integrierter virtueller Geräte-App (`/device-app/`).

## Installation auf Linux-Servern per `curl`

Direkt von einer laufenden Smarthome-Instanz installieren (Ubuntu, Debian, Raspberry Pi OS, Fedora/RHEL, Arch, Alpine):

```bash
curl -fsSL https://<DEINE-SERVER-URL>/install.sh | sudo bash
```

Oder direkt aus dem GitHub-Repository:

```bash
curl -fsSL https://raw.githubusercontent.com/blassbichlersam-star/smarthome/main/install.sh | sudo bash
```

Das Installationsskript erledigt automatisch:
- Installation von Node.js 22 LTS (falls noch nicht vorhanden)
- Herunterladen und Entpacken der Smarthome-App nach `/opt/smarthome`
- Konfiguration in `/etc/smarthome/smarthome.env` und Datenverzeichnis `/var/lib/smarthome`
- Einrichtung und Start eines `systemd`-Dienstes (`smarthome.service`) auf Port `3000`

### Wichtige Optionen

```bash
curl -fsSL https://<DEINE-SERVER-URL>/install.sh | sudo bash -s -- --port 8080 --dir /opt/smarthome --data-dir /var/lib/smarthome
```

- `--port <port>`: HTTP-/WebSocket-Port (Standard: `3000`)
- `--admin-password <passwort>`: Optional Admin-Passwort (>= 10 Zeichen) vorab setzen (sonst erfolgt die Ersteinrichtung im Browser)
- `--no-service`: Ohne `systemd`-Dienst installieren (z. B. in Containern)
- `--uninstall` / `--purge`: Dienst & Programmdateien (optional inkl. Daten) entfernen

### Dienst-Steuerung

```bash
sudo systemctl status smarthome
sudo journalctl -u smarthome -f
sudo systemctl restart smarthome
```
