type StorageApi = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Observation = { at: number; base: string; latest: string; clear: boolean; failed: boolean; initial: boolean };

// Only explicitly checked, untracked purchases need a public version reference.
// Bind membership to the last saved snapshot, never a partial page or a search box.
export class PurchaseHistory {
  private storage?: StorageApi;
  private key = "";
  private ids = new Set<string>();
  private records = new Map<string, Observation>();
  warning = "";
  generation = 0;

  constructor(storage?: StorageApi) { this.storage = storage }
  private get store() { return this.storage ?? globalThis.localStorage }

  bind(path: string, rows: readonly {id: string}[]) {
    this.generation++;
    this.ids = new Set(rows.map(row => row.id));
    const key = "purchased-releases:v1:" + path;
    if (key !== this.key) {
      this.key = key;
      this.records.clear();
      try {
        const data = this.store?.getItem(key);
        if (!data) return;
        for (const [id, r] of Object.entries(JSON.parse(data) as Record<string, Observation>)) {
          if (r && Number.isFinite(r.at) && ["clear", "failed", "initial"].every(k => typeof r[k as keyof Observation] === "boolean")
            && [r.base,r.latest].every(s => typeof s === "string" && s.length <= 64)) this.records.set(id,r);
        }
      } catch { this.warning = "无法读取已购版本记录，请重新检查" }
    }
    const before = this.records.size;
    for (const id of this.records.keys()) if (!this.ids.has(id)) this.records.delete(id);
    if (before !== this.records.size) this.persist();
  }
  private persist() {
    try {
      if (this.records.size) this.store.setItem(this.key, JSON.stringify(Object.fromEntries(this.records)));
      else this.store?.removeItem(this.key);
      this.warning = "";
    } catch { this.warning = "本机版本记录存储失败，重新打开后可能丢失本次结果" }
  }
  clear() {
    this.generation++;
    this.ids.clear();
    this.records.clear();
    if (this.key) this.persist();
    if (this.warning) throw Error("未能清除已购版本记录，请重试");
  }
  has(id: string) { return this.ids.has(id) }
  get(id: string) { return this.records.get(id) }
  record(id: string, latest: string, clear: boolean, failed = false) {
    if (!this.has(id)) return;
    const previous = this.get(id)?.base ?? "";
    const initial = !previous && clear && !!latest && !failed;
    this.records.set(id, { at: Date.now(), base: initial ? latest : previous, latest, clear, failed, initial });
    this.persist();
  }
  acknowledge(id: string) {
    const r = this.get(id);
    if (r?.clear && r.latest && !r.failed) {
      this.records.set(id, { ...r, base: r.latest, initial: false });
      this.persist();
    }
  }
}
