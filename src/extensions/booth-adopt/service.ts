import { catalogService, searchService } from "virtual:modules";
export { TaskCenter } from "./TaskCenter";
export { Feedback } from "../booth-picker/Feedback";
export { useLibraryProducts } from "./useLibraryProducts";

// Resolve virtual bindings after the registry has finished initializing.
export function services() {
  return { catalog: catalogService, search: searchService };
}
