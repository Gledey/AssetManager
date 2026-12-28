// Shared by script-driven extensions. Only parse data, never execute JavaScript.
export function parseLines<T>(text: string, parse: (line: string) => T): T[] {
  const rules: T[] = [];
  for (const [i, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    try { rules.push(parse(line)); }
    catch (error) {
      throw Error("第 " + (i + 1) + " 行：" + (error instanceof Error ? error.message : String(error)));
    }
  }
  return rules;
}

export function pattern(source: string, flags: string) {
  if (!source || /[^iu]/.test(flags)) throw Error("正则不能为空，标志只支持 i、u");
  try { return new RegExp(source, flags); }
  catch (error) { throw Error("无效的正则表达式：" + String(error)); }
}

interface Script {
  id: string;
  name: string;
  script: string;
}
type Preset = Script & { builtin: boolean };

export function ruleStore<T>(enabledKey: string, scriptKey: string, defaults: string,
  parse: (text: string) => T, extraBuiltins: readonly Script[] = []) {
  const listeners = new Set<() => void>();
  const presetsKey = scriptKey + ":presets", activeKey = scriptKey + ":active";
  const builtins = [{ id: "builtin:default", name: "默认脚本", script: defaults }, ...extraBuiltins]
    .map(item => ({ ...item, builtin: true }));
  const first = builtins[0];
  type State = {
    enabled: boolean; script: string; rules: T; activeId: string; presets: readonly Preset[];
  };

  function load(): State {
    const presets = [...builtins];
    try {
      const data = JSON.parse(localStorage.getItem(presetsKey) ?? "[]");
      if (Array.isArray(data)) for (const item of data) {
        if (typeof item?.id !== "string" || !item.id.startsWith("custom:") ||
            typeof item.name !== "string" || typeof item.script !== "string") continue;
        const name = item.name.trim();
        if (!name || Array.from(name).length > 40 || presets.some(p => p.id === item.id || p.name === name)) continue;
        presets.push({ id: item.id, name, script: item.script, builtin: false });
      }
    } catch { /* A damaged list must not invalidate the legacy script. */ }
    const enabled = localStorage.getItem(enabledKey) !== "false";
    const script = localStorage.getItem(scriptKey) ?? defaults;
    const id = localStorage.getItem(activeKey);
    const active = presets.find(p => p.id === id && p.script === script) ?? builtins.find(p => p.script === script);
    try { return { enabled, presets, script, rules: parse(script), activeId: active?.id ?? "" }; }
    catch { return { enabled, presets, script: defaults, rules: parse(defaults), activeId: first.id }; }
  }
  let state: State | undefined;
  const get = () => state ??= load();

  function persist(next: State) {
    const previous = get();
    const changes: [string, string | null][] = [];
    if (next.presets !== previous.presets) {
      const custom = next.presets.filter(p => !p.builtin).map(({ id, name, script }) => ({ id, name, script }));
      changes.push([presetsKey, JSON.stringify(custom)]);
    }
    if (next.enabled !== previous.enabled) changes.push([enabledKey, String(next.enabled)]);
    if (next.rules !== previous.rules || next.activeId !== previous.activeId || next.script !== previous.script) {
      changes.push([scriptKey, next.script === defaults ? null : next.script], [activeKey, next.activeId]);
    }
    const undo: typeof changes = [];
    function write(key: string, value: string | null) {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    try {
      for (const [key, value] of changes) {
        const old = localStorage.getItem(key);
        write(key, value);
        undo.push([key, old]);
      }
    } catch {
      for (const [key, value] of undo.reverse()) {
        try { write(key, value); } catch { /* Storage may have become unavailable. */ }
      }
      throw Error("保存失败，请检查本地存储权限和剩余空间");
    }
    state = next;
    listeners.forEach(listener => listener());
  }

  function activate(script: string, activeId: string, presets = get().presets) {
    persist({ ...get(), presets, script, activeId, rules: parse(script) });
  }
  function find(id: string) {
    const preset = get().presets.find(p => p.id === id);
    if (!preset) throw Error("找不到该脚本");
    return preset;
  }
  return {
    get, defaults, parse,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    toggle(enabled: boolean) {
      if (typeof enabled !== "boolean") throw Error("开关状态无效");
      persist({ ...get(), enabled });
    },
    save(script: string) {
      if (script === defaults) return activate(defaults, first.id);
      const { activeId, presets } = get();
      const active = presets.find(p => p.id === activeId);
      if (active && !active.builtin) {
        activate(script, active.id, presets.map(p => p === active ? { ...p, script } : p));
      } else {
        activate(script, builtins.find(p => p.script === script)?.id ?? "");
      }
    },
    select(id: string) {
      activate(find(id).script, id);
    },
    saveAs(name: string, script: string) {
      name = name.trim();
      if (!name || Array.from(name).length > 40) throw Error("脚本名称需为 1 至 40 个字符");
      const { presets } = get();
      const existing = presets.find(p => p.name === name);
      if (existing?.builtin) throw Error("不能与内置脚本重名");
      const id = existing?.id ?? "custom:" + Date.now() + "-" + Math.random().toString(36).slice(2);
      const item = { id, name, script, builtin: false };
      activate(script, id, existing ? presets.map(p => p === existing ? item : p) : [...presets, item]);
    },
    remove(id: string) {
      if (find(id).builtin) throw Error("不能删除内置脚本");
      const current = get();
      const presets = current.presets.filter(p => p.id !== id);
      if (current.activeId === id) activate(defaults, first.id, presets);
      else persist({ ...current, presets });
    },
  };
}
