declare module "virtual:modules" {
  type ExtensionId = keyof typeof import("../scripts/modules.mjs").modules;
  export const enabledExtensions: readonly ExtensionId[];
  export function hasExtension(id: ExtensionId): boolean;
  export const extensionRegistry: {
    readonly "booth-picker"?: typeof import("./extensions/booth-picker/index");
    readonly "booth-catalog"?: typeof import("./extensions/booth-catalog/index");
    readonly "booth-batch"?: typeof import("./extensions/booth-batch/index");
    readonly "booth-adopt"?: typeof import("./extensions/booth-adopt/index");
    readonly "name-search"?: typeof import("./extensions/name-search/index");
  };
  export const picker: typeof extensionRegistry["booth-picker"];
  export const catalog: typeof extensionRegistry["booth-catalog"];
  export const batchImport: typeof extensionRegistry["booth-batch"];
  export const adopt: typeof extensionRegistry["booth-adopt"];
  export const search: typeof extensionRegistry["name-search"];
}
