import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { VirtualBleDevice } from "./simulators/ble-sim.js";
import { VirtualMcuDevice } from "./simulators/mcu-sim.js";

export interface SavedTestPreset {
  id: string;
  name: string;
  description: string;
  bleDevices: VirtualBleDevice[];
  mcuDevices: VirtualMcuDevice[];
  createdAt: string;
}

export class PresetStore {
  private readonly dir: string;
  private items = new Map<string, SavedTestPreset>();

  constructor(dir: string) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.load();
  }

  private load() {
    if (!fs.existsSync(this.dir)) return;
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")) as SavedTestPreset;
        if (parsed?.id) this.items.set(parsed.id, parsed);
      } catch {
        // ignore invalid preset files
      }
    }
  }

  list(): SavedTestPreset[] {
    return Array.from(this.items.values());
  }

  get(id: string): SavedTestPreset | undefined {
    return this.items.get(id);
  }

  saveCustom(
    name: string,
    description: string,
    bleDevices: VirtualBleDevice[],
    mcuDevices: VirtualMcuDevice[],
  ): SavedTestPreset {
    const id = `preset_${crypto.randomBytes(6).toString("hex")}`;
    const preset: SavedTestPreset = {
      id,
      name,
      description,
      bleDevices: structuredClone(bleDevices),
      mcuDevices: structuredClone(mcuDevices),
      createdAt: new Date().toISOString(),
    };
    this.items.set(id, preset);
    fs.writeFileSync(path.join(this.dir, `${id}.json`), JSON.stringify(preset, null, 2), "utf8");
    return preset;
  }
}
