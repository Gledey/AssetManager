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

export function ruleStore<T>(enabledKey: string, scriptKey: string, defaults: string, parse: (text: string) => T) {
  const listeners = new Set<() => void>();
  function load() {
    const enabled = localStorage.getItem(enabledKey) !== "false";
    const script = localStorage.getItem(scriptKey) ?? defaults;
    try { return { enabled, script, rules: parse(script) }; }
    catch { return { enabled, script: defaults, rules: parse(defaults) }; }
  }
  let state: ReturnType<typeof load> | undefined;
  const get = () => state ??= load();
  function update(next: ReturnType<typeof load>) {
    state = next;
    listeners.forEach(listener => listener());
  }
  return {
    get, defaults, parse,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    toggle(enabled: boolean) {
      localStorage.setItem(enabledKey, String(enabled));
      update({ ...get(), enabled });
    },
    save(script: string) {
      const rules = parse(script);
      if (script === defaults) localStorage.removeItem(scriptKey);
      else localStorage.setItem(scriptKey, script);
      update({ ...get(), script, rules });
    },
  };
}
