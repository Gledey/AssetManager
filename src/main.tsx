import { createRoot } from "react-dom/client";
// Establish Tailwind layer order before any component imports CSS.
import "./styles.css";
import App from "./core/App";

createRoot(document.getElementById("root")!).render(<App />);
