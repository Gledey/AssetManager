// Only extensions with a frontend entry participate in the module and CSS graphs.
export const modules = {
  "booth-catalog": { requires: [], entry: true, binding: "catalog" },
  "booth-picker":  { requires: [], entry: true, binding: "picker" },
  "archive-clues": { requires: ["booth-picker"] },
  "booth-batch":   { requires: ["booth-picker"], entry: true, binding: "batchImport" },
  "booth-adopt":   { requires: ["booth-picker"], entry: true, binding: "adopt" },
  "name-search":   { requires: ["booth-picker", "booth-catalog"], entry: true, binding: "search" },
};

export function resolveModules(input) {
  const value = input?.trim() ?? "full";
  if (!value || value === "core") return [];
  const requested = value === "full" || value === "extensions"
    ? Object.keys(modules) : value.split(",").map(id => id.trim());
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
    ...entries.map((id, i) => `import * as ext${i} from "/src/extensions/${id}/index.ts";`),
    ...Object.entries(modules).filter(([, spec]) => spec.entry).map(([id, spec]) => {
      const i = entries.indexOf(id);
      return i < 0 ? "export const " + spec.binding + " = undefined;" : "export { ext" + i + " as " + spec.binding + " };";
    }),
    `export const enabledExtensions = Object.freeze(${JSON.stringify(enabled)});`,
    "export const hasExtension = id => enabledExtensions.includes(id);",
    `export const extensionRegistry = { ${entries.map((id, i) => `"${id}": ext${i}`).join(", ")} };`,
  ].join("\n");
}

export function styleSources(enabled) {
  const paths = ["core", "ui", ...enabled.filter(id => modules[id].entry).map(id => "extensions/" + id)];
  return paths.map(path => `@source "./${path}";`).join("\n");
}
