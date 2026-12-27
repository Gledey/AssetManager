// Only extensions with a frontend entry participate in the module and CSS graphs.
export const modules = {
  "booth-catalog": { requires: [], entry: true, service: "catalogService" },
  "booth-picker":  { requires: [], entry: true },
  "archive-clues": { requires: ["booth-picker"] },
  "booth-batch":   { requires: ["booth-picker"], entry: true },
  "booth-adopt":   { requires: ["booth-picker"], entry: true },
  "name-search":   { requires: ["booth-picker", "booth-catalog"], entry: true, service: "searchService" },
};

const presets = {
  lite: [],
  standalone: ["archive-clues", "booth-adopt", "booth-batch", "booth-picker"],
  full: Object.keys(modules),
};

export function resolveModules(input) {
  const value = input?.trim() ?? "full";
  const preset = !value || value === "core" ? "lite" : value === "extensions" ? "full" : value;
  const requested = Object.hasOwn(presets, preset)
    ? presets[preset] : value.split(",").map(id => id.trim());
  const enabled = new Set();
  function add(id) {
    if (!Object.hasOwn(modules, id)) throw Error(`未知扩展模块 "${id}"`);
    if (enabled.has(id)) return;
    enabled.add(id);
    modules[id].requires.forEach(add);
  }
  requested.forEach(add);
  if (enabled.has("name-search") && !enabled.has("booth-batch") && !enabled.has("booth-adopt")) {
    throw Error("name-search 需要 booth-batch 或 booth-adopt");
  }
  return [...enabled].sort();
}

export function buildPlan(input) {
  const enabled = resolveModules(input);
  const selection = enabled.join(",") || "core";
  const cargoArgs = ["--no-default-features"];
  if (enabled.length) cargoArgs.push("--features", selection);
  return { enabled, selection, cargoArgs };
}

export function registrySource(enabled) {
  const entries = enabled.filter(id => modules[id].entry);
  return [
    ...entries.map((id, i) => `import ext${i} from "/src/extensions/${id}/index.ts";`),
    ...Object.entries(modules).filter(([, spec]) => spec.service).map(([id, spec]) =>
      entries.includes(id)
        ? 'export * as ' + spec.service + ' from "/src/extensions/' + id + '/service.ts";'
        : "export const " + spec.service + " = undefined;"),
    "export const extensions = Object.freeze([" + entries.map((_, i) => "ext" + i).join(", ") + "]);",
    `export const enabledExtensions = Object.freeze(${JSON.stringify(enabled)});`,
    "export const hasExtension = id => enabledExtensions.includes(id);",
  ].join("\n");
}

export function styleSources(enabled) {
  const paths = ["core", "ui", ...enabled.filter(id => modules[id].entry).map(id => "extensions/" + id)];
  return paths.map(path => `@source "./${path}";`).join("\n");
}
