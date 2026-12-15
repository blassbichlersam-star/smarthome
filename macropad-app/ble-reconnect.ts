export type BleReconnectStatus = "paired_idle" | "connected" | "out_of_range" | "reconnecting";

export type BleRssiTier = "excellent" | "good" | "fair" | "weak" | "none";

export interface BleRssiClassification {
  rssi: number | null;
  bars: 0 | 1 | 2 | 3 | 4;
  tier: BleRssiTier;
  label: string;
  dbmText: string;
  percent: number;
}

export interface PairedBleDeviceRecord {
  key: string;
  targetId?: string | null;
  controllerId?: string | null;
  name: string;
  bleMac: string;
  addressType?: number | null;
  bleProtocol?: string | null;
  bleServiceUuid?: string | null;
  bleCharUuid?: string | null;
  webDeviceId?: string | null;
  autoReconnect: boolean;
  status: BleReconnectStatus;
  pairedAt: string;
  lastSeenAt: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  reconnectAttempts: number;
  nextRetryAtMs: number;
  lastRssi?: number | null;
  lastError?: string | null;
}

export interface BleScanAdvertisement {
  address: string;
  name?: string | null;
  rssi?: number | null;
  service_uuids?: string[] | null;
  address_type?: number | null;
  ble_protocol?: string | null;
  ble_service_uuid?: string | null;
  ble_char_uuid?: string | null;
}

const GENERIC_PLACEHOLDER_NAMES = new Set(["neue ble-led", "bluetooth led", "ble led", "govee h617a", ""]);
const EXAMPLE_PLACEHOLDER_MAC = "A4:C1:38:00:11:22";

export function normalizeBleMac(mac?: string | null): string {
  const raw = String(mac || "").trim().toUpperCase();
  if (!raw || raw === EXAMPLE_PLACEHOLDER_MAC) return "";
  return raw;
}

export function isUsableBleName(name?: string | null): boolean {
  const clean = String(name || "").trim().toLowerCase();
  return clean.length > 0 && !GENERIC_PLACEHOLDER_NAMES.has(clean);
}

export function normalizeBleRssi(rssi?: number | null): number | null {
  if (rssi === null || rssi === undefined) return null;
  const n = Math.round(Number(rssi));
  if (!Number.isFinite(n) || n >= 0 || n < -127) return null;
  return n;
}

export function classifyBleRssi(
  rssi?: number | null,
  status?: BleReconnectStatus | string | null,
): BleRssiClassification {
  if (status === "out_of_range") {
    return {
      rssi: null,
      bars: 0,
      tier: "none",
      label: "Außer Reichweite",
      dbmText: "– dBm",
      percent: 0,
    };
  }
  const clean = normalizeBleRssi(rssi);
  if (clean === null) {
    return {
      rssi: null,
      bars: 0,
      tier: "none",
      label: "Kein Signal",
      dbmText: "– dBm",
      percent: 0,
    };
  }
  const dbmText = `${clean} dBm`;
  const percent = Math.max(5, Math.min(100, Math.round(((clean + 100) / 60) * 100)));
  if (clean >= -60) {
    return { rssi: clean, bars: 4, tier: "excellent", label: "Sehr stark", dbmText, percent };
  }
  if (clean >= -72) {
    return { rssi: clean, bars: 3, tier: "good", label: "Gut", dbmText, percent };
  }
  if (clean >= -84) {
    return { rssi: clean, bars: 2, tier: "fair", label: "Mäßig", dbmText, percent };
  }
  return { rssi: clean, bars: 1, tier: "weak", label: "Schwach", dbmText, percent };
}

export function computeReconnectBackoffMs(attempt: number, baseMs = 2000, maxMs = 30_000): number {
  const safeAttempt = Math.max(0, Math.min(10, Math.floor(Number(attempt) || 0)));
  const raw = baseMs * Math.pow(2, safeAttempt);
  return Math.min(maxMs, Math.max(baseMs, raw));
}

export function buildPairedDeviceKey(input: {
  targetId?: string | null;
  bleMac?: string | null;
  webDeviceId?: string | null;
  name?: string | null;
}): string {
  const mac = normalizeBleMac(input.bleMac);
  if (mac) return `mac:${mac}`;
  const webId = String(input.webDeviceId || "").trim();
  if (webId) return `web:${webId}`;
  const targetId = String(input.targetId || "").trim();
  if (targetId) return `target:${targetId}`;
  const name = String(input.name || "").trim().toLowerCase();
  return `name:${name || "unknown"}`;
}

export function isRandomMacBleProtocol(protocol?: string | null, name?: string | null): boolean {
  const proto = String(protocol || "").trim().toLowerCase();
  if (proto === "duoco" || proto === "duoco_strip" || proto === "magic_lantern" || proto === "melk_oa21") {
    return true;
  }
  const upper = String(name || "").trim().toUpperCase();
  return upper.startsWith("SHY-") || upper.startsWith("MELK-") || upper.includes("ELK-BLEDOM");
}

export function matchesBleAdvertisement(
  paired: Pick<PairedBleDeviceRecord, "bleMac" | "name" | "bleServiceUuid" | "bleProtocol">,
  adv: BleScanAdvertisement,
): boolean {
  const randomMacStrip =
    isRandomMacBleProtocol(paired.bleProtocol, paired.name) ||
    isRandomMacBleProtocol(adv.ble_protocol, adv.name);

  if (isUsableBleName(paired.name) && isUsableBleName(adv.name)) {
    const want = paired.name.trim().toLowerCase();
    const got = String(adv.name || "").trim().toLowerCase();
    if (got === want || (randomMacStrip && (got.startsWith(want) || want.startsWith(got)))) {
      return true;
    }
  }

  const pairedMac = normalizeBleMac(paired.bleMac);
  const advMac = normalizeBleMac(adv.address);
  if (!randomMacStrip && pairedMac && advMac) {
    return pairedMac === advMac;
  }

  if (isUsableBleName(paired.name) && isUsableBleName(adv.name)) {
    const want = paired.name.trim().toLowerCase();
    const got = String(adv.name || "").trim().toLowerCase();
    if (got === want || got.startsWith(want) || want.startsWith(got)) {
      return true;
    }
  }

  if (randomMacStrip && pairedMac && advMac && pairedMac === advMac) {
    return true;
  }

  const wantSvc = String(paired.bleServiceUuid || "").trim().toLowerCase();
  if (wantSvc.length > 4 && Array.isArray(adv.service_uuids)) {
    const wantShort = wantSvc.length === 36 && wantSvc.startsWith("0000") ? wantSvc.slice(4, 8) : wantSvc;
    for (const rawUuid of adv.service_uuids) {
      const u = String(rawUuid || "").trim().toLowerCase();
      if (!u) continue;
      if (u === wantSvc || u === wantShort || u.endsWith(wantSvc) || wantSvc.includes(u)) {
        return true;
      }
    }
  }

  return false;
}

export function markPairedDeviceOutOfRange(
  record: PairedBleDeviceRecord,
  nowMs = Date.now(),
  errorMsg?: string | null,
): PairedBleDeviceRecord {
  const nextDelay = computeReconnectBackoffMs(record.reconnectAttempts);
  return {
    ...record,
    status: "out_of_range",
    lastDisconnectedAt: new Date(nowMs).toISOString(),
    nextRetryAtMs: nowMs + nextDelay,
    lastError: errorMsg !== undefined ? errorMsg : record.lastError || "Außer Reichweite",
  };
}

export function recordConnectAttemptResult(
  record: PairedBleDeviceRecord,
  success: boolean,
  nowMs = Date.now(),
  errorMsg?: string | null,
  rssi?: number | null,
): PairedBleDeviceRecord {
  const iso = new Date(nowMs).toISOString();
  const cleanRssi = normalizeBleRssi(rssi);
  if (success) {
    return {
      ...record,
      status: "connected",
      lastSeenAt: iso,
      lastConnectedAt: iso,
      reconnectAttempts: 0,
      nextRetryAtMs: 0,
      lastRssi: cleanRssi !== null ? cleanRssi : record.lastRssi ?? null,
      lastError: null,
    };
  }
  const nextAttempts = Math.min(20, (record.reconnectAttempts || 0) + 1);
  const backoff = computeReconnectBackoffMs(nextAttempts - 1);
  return {
    ...record,
    status: "out_of_range",
    reconnectAttempts: nextAttempts,
    nextRetryAtMs: nowMs + backoff,
    lastRssi: cleanRssi !== null ? cleanRssi : record.lastRssi ?? null,
    lastError: errorMsg || record.lastError || "Gerät nicht erreichbar",
  };
}

export function reconcilePairedDevicesWithScan(
  records: PairedBleDeviceRecord[],
  scannedAdvs: BleScanAdvertisement[],
  nowMs = Date.now(),
): {
  records: PairedBleDeviceRecord[];
  returnedInRange: PairedBleDeviceRecord[];
  resolvedMacs: Array<{ key: string; bleMac: string }>;
} {
  const iso = new Date(nowMs).toISOString();
  const returnedInRange: PairedBleDeviceRecord[] = [];
  const resolvedMacs: Array<{ key: string; bleMac: string }> = [];

  const updated = records.map((rec) => {
    const match = scannedAdvs.find((adv) => matchesBleAdvertisement(rec, adv));
    if (!match) {
      return rec;
    }

    const prevMac = normalizeBleMac(rec.bleMac);
    const hadMissingMac = !prevMac;
    const resolvedMac = normalizeBleMac(match.address);
    const isRandomStrip =
      isRandomMacBleProtocol(rec.bleProtocol, rec.name) ||
      isRandomMacBleProtocol(match.ble_protocol, match.name);
    const macChanged = Boolean(isRandomStrip && resolvedMac && prevMac && resolvedMac !== prevMac);
    const nextMac = resolvedMac || rec.bleMac;
    if ((hadMissingMac || macChanged) && resolvedMac) {
      resolvedMacs.push({ key: rec.key, bleMac: resolvedMac });
    }

    const wasAway = rec.status === "out_of_range" || rec.status === "paired_idle";
    const nextStatus: BleReconnectStatus =
      rec.status === "connected" ? "connected" : rec.autoReconnect && wasAway ? "reconnecting" : rec.status;

    const nextRec: PairedBleDeviceRecord = {
      ...rec,
      bleMac: nextMac,
      addressType: match.address_type ?? rec.addressType ?? null,
      bleProtocol: rec.bleProtocol || match.ble_protocol || null,
      bleServiceUuid: rec.bleServiceUuid || match.ble_service_uuid || null,
      bleCharUuid: rec.bleCharUuid || match.ble_char_uuid || null,
      lastSeenAt: iso,
      lastRssi: match.rssi ?? rec.lastRssi ?? null,
      reconnectAttempts: 0,
      nextRetryAtMs: wasAway && rec.autoReconnect ? nowMs : rec.nextRetryAtMs,
      status: nextStatus,
      lastError: null,
    };

    if (wasAway && rec.autoReconnect) {
      returnedInRange.push(nextRec);
    }
    return nextRec;
  });

  return { records: updated, returnedInRange, resolvedMacs };
}

export function planReconnectActions(records: PairedBleDeviceRecord[], nowMs = Date.now()): PairedBleDeviceRecord[] {
  return records.filter(
    (rec) =>
      rec.autoReconnect &&
      rec.status !== "connected" &&
      (rec.nextRetryAtMs <= 0 || nowMs >= rec.nextRetryAtMs),
  );
}

export function syncPairedDevicesFromControllers(
  existing: PairedBleDeviceRecord[],
  controllers: Array<{
    id: string;
    direct_targets?: Array<{
      id?: string;
      name?: string;
      transport?: string;
      ble_mac?: string;
      ble_protocol?: string;
      ble_service_uuid?: string;
      ble_char_uuid?: string;
      auto_reconnect?: boolean;
      web_device_id?: string;
    }>;
  }>,
  nowIso = new Date().toISOString(),
): PairedBleDeviceRecord[] {
  const byKey = new Map<string, PairedBleDeviceRecord>();
  for (const rec of existing) {
    byKey.set(rec.key, rec);
  }

  for (const ctrl of controllers) {
    for (const t of ctrl.direct_targets || []) {
      if (!t || t.transport !== "ble_gatt") continue;
      const mac = normalizeBleMac(t.ble_mac);
      const hasName = isUsableBleName(t.name);
      if (!mac && !hasName && !t.web_device_id) continue;

      const prelimKey = buildPairedDeviceKey({
        targetId: t.id || null,
        bleMac: mac,
        webDeviceId: t.web_device_id || null,
        name: t.name || null,
      });

      const prev =
        byKey.get(prelimKey) ||
        Array.from(byKey.values()).find(
          (r) =>
            (t.id && r.targetId === t.id) ||
            (mac && normalizeBleMac(r.bleMac) === mac) ||
            (t.web_device_id && r.webDeviceId === t.web_device_id),
        );

      const effectiveMac = mac || normalizeBleMac(prev?.bleMac);
      const key = buildPairedDeviceKey({
        targetId: t.id || prev?.targetId || null,
        bleMac: effectiveMac,
        webDeviceId: t.web_device_id || prev?.webDeviceId || null,
        name: t.name || prev?.name || null,
      });

      const autoReconnect = t.auto_reconnect !== false;
      const merged: PairedBleDeviceRecord = prev
        ? {
            ...prev,
            key,
            targetId: t.id || prev.targetId || null,
            controllerId: ctrl.id || prev.controllerId || null,
            name: String(t.name || prev.name || effectiveMac || "Bluetooth LED"),
            bleMac: effectiveMac,
            bleProtocol: t.ble_protocol || prev.bleProtocol || null,
            bleServiceUuid: t.ble_service_uuid || prev.bleServiceUuid || null,
            bleCharUuid: t.ble_char_uuid || prev.bleCharUuid || null,
            webDeviceId: t.web_device_id || prev.webDeviceId || null,
            autoReconnect,
          }
        : {
            key,
            targetId: t.id || null,
            controllerId: ctrl.id || null,
            name: String(t.name || mac || "Bluetooth LED"),
            bleMac: mac,
            addressType: null,
            bleProtocol: t.ble_protocol || null,
            bleServiceUuid: t.ble_service_uuid || null,
            bleCharUuid: t.ble_char_uuid || null,
            webDeviceId: t.web_device_id || null,
            autoReconnect,
            status: "paired_idle",
            pairedAt: nowIso,
            lastSeenAt: null,
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            reconnectAttempts: 0,
            nextRetryAtMs: 0,
            lastRssi: null,
            lastError: null,
          };

      if (prev && prev.key !== key) {
        byKey.delete(prev.key);
      }
      byKey.set(key, merged);
    }
  }

  return Array.from(byKey.values());
}
