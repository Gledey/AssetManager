declare module "virtual:modules" {
  type ExtensionId = keyof typeof import("../scripts/modules.mjs").modules;
  export const extensions: readonly import("./core/extension").ExtensionDefinition[];
  export const enabledExtensions: readonly ExtensionId[];
  export function hasExtension(id: ExtensionId): boolean;
  export const catalogService: typeof import("./extensions/booth-catalog/service") | undefined;
  export const adoptMatcher: typeof import("./extensions/booth-adopt/service") | undefined;
  export const batchMatcher: typeof import("./extensions/booth-batch/service") | undefined;
  export const searchService: typeof import("./extensions/name-search/service") | undefined;
}
