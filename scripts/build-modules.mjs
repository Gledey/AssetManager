import { buildPlan } from "./modules.mjs";

const [action, input, ...extra] = process.argv.slice(2);
if (extra.length || !["web", "build", "dev"].includes(action)) {
  throw Error("用法: node scripts/build-modules.mjs <web|build|dev> [lite|core|standalone|full|扩展列表]");
}
const { selection, cargoArgs } = buildPlan(input ?? process.env.VITE_MODULES);
process.env.VITE_MODULES = selection;
console.log(`VITE_MODULES=${selection} / cargo ${cargoArgs.join(" ")}`);

if (action === "web") {
  const { build } = await import("vite");
  await build();
} else {
  // Tauri passes arguments after -- to Cargo. Its frontend hooks inherit VITE_MODULES.
  const { run } = await import("@tauri-apps/cli");
  await run([action, "--", ...cargoArgs, "--locked"]);
}
