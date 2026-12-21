# Sicherheit & Schlüsselverwaltung (SmartHome)

## 1. Netzwerk-Defaults (Docker)
Standardmäßig bindet `docker-compose.yml` die Ports `3000` (HTTP) und `3443` (HTTPS) nur an `127.0.0.1` (`SMARTHOME_BIND=127.0.0.1`).

- **Empfohlen (HTTPS mit Reverse Proxy):** Das Caddy-Profil nutzen:
  ```bash
  docker compose --profile proxy up -d
  ```
- **Direkter Heimnetz-Zugriff (LAN):** Bewusst in `.env` setzen:
  ```bash
  SMARTHOME_BIND=0.0.0.0
  ```

## 2. Credential Vault (`SMARTHOME_SECRET_KEY`)
- **Zufälligen 256-Bit-Schlüssel erzeugen (empfohlen):**
  ```bash
  openssl rand -hex 32
  ```
- **Passwort-Ableitung:** Passphrasen werden über `scrypt` (`N=16384, r=8, p=1`) abgeleitet; 64-stellige Hex-Schlüssel werden direkt als 32-Byte-AES-Schlüssel verwendet.
- **Mindeststärke in Produktion:** Schlüssel kürzer als 16 Zeichen oder bekannte Standardwörter werden beim Start abgelehnt (`NODE_ENV=production`).
- **Rückwärtskompatibilität:** Bereits gespeicherte `enc:v1:`-Einträge werden weiterhin entschlüsselt; neue Werte werden automatisch im Format `enc:v2:` gespeichert.
- **Ohne `SMARTHOME_SECRET_KEY`:** Erzeugt der Server automatisch einen zufälligen 256-Bit-Schlüssel in `<DATA_DIR>/.secret.key` (Dateirechte `0600`). Diese Datei zusammen mit Backups sicher aufbewahren.
- **Schlüsselrotation:** Über `SecretVault.reencrypt(stored, previousVault)` können verschlüsselte Felder von einem alten auf einen neuen Schlüssel umgeschlüsselt werden. Vor jeder Rotation ein Backup erstellen.

## 3. Reproduzierbare & geprüfte Installation (`install.sh`)
Statt unbesehen `main` mit Root-Rechten auszuführen, kann die Installation auf einen festen Tag/Commit gepinnt und per SHA-256-Prüfsumme verifiziert werden:

```bash
# 1. Skript zuerst herunterladen und prüfen
curl -fsSL https://raw.githubusercontent.com/blassbichlersam-star/smarthome/<TAG_OR_COMMIT>/install.sh -o install.sh
less install.sh

# 2. Gepinnt installieren (Git-Tag oder Commit-SHA)
sudo bash install.sh --ref <TAG_OR_COMMIT>

# Oder mit Bundle + SHA-256-Prüfung
sudo bash install.sh --bundle-url https://example.org/smarthome.tar.gz --sha256 <64-HEX-SHA256>
```

Bei angegebener `--sha256` bricht der Installer bei jeder Abweichung sofort ab und nutzt keinen ungeprüften Fallback.
