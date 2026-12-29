// Only extensions with a frontend entry participate in the module and CSS graphs.
export const modules = {
  "title-cleaner": { requires: [], entry: true, rust: false },
  "auto-category": { requires: [], entry: true, rust: false },
  "bundled-font": { requires: [], entry: true, rust: false },
  "booth-catalog": { requires: [], entry: true, service: "catalogService" },
  "booth-picker":  { requires: [], entry: true },
  "archive-clues": { requires: ["booth-picker"] },
  "archive-export": { requires: [], entry: true },
  "batch-import":  { requires: [], entry: true },
  "booth-batch":   { requires: ["batch-import", "booth-picker"], entry: true, service: "batchMatcher" },
  "booth-adopt":   { requires: ["batch-import", "booth-picker"], entry: true, service: "adoptMatcher" },
  "disk-analysis": { requires: [], entry: true },
  "name-search":   { requires: ["booth-picker", "booth-catalog"], entry: true, service: "searchService" },
};

const presets = {
  core: [],
  lite: ["archive-export", "auto-category", "batch-import", "bundled-font", "title-cleaner"],
  standalone: ["archive-clues", "archive-export", "auto-category", "batch-import", "booth-adopt", "booth-batch", "booth-picker", "bundled-font", "disk-analysis", "title-cleaner"],
  full: Object.keys(modules),
};

export function resolveModules(input) {
  const value = input?.trim() ?? "full";
  const preset = !value ? "core" : value === "extensions" ? "full" : value;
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

export function rustModules(enabled) {
  return enabled.filter(id => modules[id]?.rust !== false);
}

export function buildPlan(input) {
  const enabled = resolveModules(input);
  const selection = enabled.join(",") || "core";
  const cargoFeatures = rustModules(enabled);
  const cargoArgs = ["--no-default-features"];
  if (cargoFeatures.length) cargoArgs.push("--features", cargoFeatures.join(","));
  return { enabled, selection, cargoFeatures, cargoArgs };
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
