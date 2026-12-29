import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPlan, modules, registrySource, resolveModules, rustModules, styleSources } from "../scripts/modules.mjs";

test("full includes twelve modules, lite includes archive export, manual batch import and web extensions and core is empty", () => {
  const full = Object.keys(modules).sort();
  assert.equal(full.length, 12);
  for (const preset of [undefined, "full", "extensions"]) {
    assert.deepEqual(resolveModules(preset), full);
  }
  const lite = ["archive-export", "auto-category", "batch-import", "bundled-font", "title-cleaner"];
  assert.deepEqual(buildPlan("lite"), {
    enabled: lite, selection: lite.join(","), cargoFeatures: ["archive-export", "batch-import"],
    cargoArgs: ["--no-default-features", "--features", "archive-export,batch-import"],
  });
  assert.deepEqual(buildPlan("archive-export"), {
    enabled: ["archive-export"], selection: "archive-export", cargoFeatures: ["archive-export"],
    cargoArgs: ["--no-default-features", "--features", "archive-export"],
  });
  for (const id of ["auto-category", "bundled-font", "title-cleaner"]) {
    assert.deepEqual(resolveModules(id), [id]);
    assert.deepEqual(buildPlan(id).cargoFeatures, []);
    assert.equal(modules[id].rust, false);
  }
  for (const preset of ["core", "", "  "]) {
    assert.deepEqual(buildPlan(preset), {
      enabled: [], selection: "core", cargoFeatures: [], cargoArgs: ["--no-default-features"],
    });
  }
});

test("standalone enables all local extensions and excludes both catalog services", () => {
  const cargoFeatures = ["archive-clues", "archive-export", "batch-import", "booth-adopt", "booth-batch", "booth-picker", "disk-analysis"];
  const enabled = [...cargoFeatures, "auto-category", "bundled-font", "title-cleaner"].sort();
  const selection = enabled.join(",");
  assert.deepEqual(buildPlan("standalone"), {
    enabled, selection, cargoFeatures, cargoArgs: ["--no-default-features", "--features", cargoFeatures.join(",")],
  });
  assert.deepEqual(buildPlan(selection), buildPlan(" standalone "));
  assert.deepEqual(buildPlan("full"), buildPlan("extensions"));
});

test("Cargo and Vite share the same sorted dependency closure", () => {
  assert.deepEqual(resolveModules("booth-batch"), ["batch-import", "booth-batch", "booth-picker"]);
  assert.deepEqual(resolveModules("archive-clues"), ["archive-clues", "booth-picker"]);
  assert.deepEqual(resolveModules("booth-adopt"), ["batch-import", "booth-adopt", "booth-picker"]);
  assert.deepEqual(resolveModules("booth-catalog"), ["booth-catalog"]);
  const plan = buildPlan(" booth-adopt,archive-clues, booth-adopt ");
  assert.equal(plan.selection, "archive-clues,batch-import,booth-adopt,booth-picker");
  assert.deepEqual(plan.cargoArgs, ["--no-default-features", "--features", plan.selection]);
  assert.deepEqual(buildPlan(plan.selection), plan);
});

test("name search needs a consumer and automatically includes catalog and picker", () => {
  for (const id of ["booth-batch", "booth-adopt"]) {
    assert.deepEqual(resolveModules("name-search," + id), ["batch-import", id, "booth-catalog", "booth-picker", "name-search"]);
  }
  for (const input of ["name-search", "name-search,booth-catalog,archive-clues"]) {
    assert.throws(() => resolveModules(input), /booth-batch.*booth-adopt/);
  }
});

test("presets cannot be combined with extension lists", () => {
  for (const preset of ["lite", "core", "standalone", "full", "extensions"]) {
    assert.throws(() => resolveModules(preset + ",booth-catalog"), /未知扩展/);
    assert.throws(() => resolveModules("booth-picker," + preset), /未知扩展/);
  }
});

test("unknown names and empty elements fail closed", () => {
  for (const input of ["typo", "constructor", "__proto__", "booth-batch,"]) {
    assert.throws(() => resolveModules(input), /未知扩展/);
  }
});

test("the virtual registry and Tailwind sources only reference enabled entries", async () => {
  const core = registrySource([]);
  assert.doesNotMatch(core, /import |extensions\//);
  const empty = await import("data:text/javascript," + encodeURIComponent(core));
  assert.deepEqual(empty.enabledExtensions, []);
  assert.equal(empty.hasExtension("name-search"), false);
  assert.deepEqual(empty.extensions, []);
  assert.ok(Object.isFrozen(empty.extensions));
  assert.equal(empty.catalogService, undefined);
  assert.equal(empty.adoptMatcher, undefined);
  assert.equal(empty.batchMatcher, undefined);
  assert.equal(empty.searchService, undefined);
  const full = registrySource(resolveModules());
  assert.match(full, /import .* from "\/src\/extensions\/name-search\/index.ts"/);
  assert.doesNotMatch(full, /import\(/);
  const css = styleSources(resolveModules("booth-batch"));
  for (const path of ["core", "ui", "extensions/booth-picker", "extensions/batch-import", "extensions/booth-batch"]) {
    assert.ok(css.includes(`@source "./${path}";`));
  }
  assert.doesNotMatch(css, /name-search|booth-catalog|@source "\.\/"/);
});

test("Cargo feature declarations match the build manifest", () => {
  // The project keeps each feature array on one line. Ignore optional crate activations.
  const toml = readFileSync(new URL("../src-tauri/Cargo.toml", import.meta.url), "utf8");
  const section = toml.split("[features]")[1].split(/\r?\n\[/)[0];
  const features = Object.fromEntries([...section.matchAll(/^([\w-]+)\s*=\s*(\[.*\])/gm)]
    .map(([, id, list]) => [id, JSON.parse(list).filter(dep => !dep.startsWith("dep:")).sort()]));
  assert.deepEqual(features.default, ["extensions"]);
  assert.equal(features.extensions.length, 9);
  assert.deepEqual(features.extensions, rustModules(resolveModules()));
  for (const [id, { requires }] of Object.entries(modules)) {
    if (modules[id].rust === false) assert.equal(features[id], undefined);
    else assert.deepEqual(features[id], rustModules(requires).sort(), id);
  }
});

test("the embedded frontend check uses exactly the sorted extension names", () => {
  const script = readFileSync(new URL("../src-tauri/build.rs", import.meta.url), "utf8");
  const names = script.match(/const EXTENSIONS:.*?=\s*\[([\s\S]*?)\];/)?.[1] ?? "";
  assert.deepEqual([...names.matchAll(/"([\w-]+)"/g)].map(match => match[1]), buildPlan("full").cargoFeatures);
});
