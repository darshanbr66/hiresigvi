import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./index.css";
import "./styles/motion.css";
import "./styles/shell.css";
import "./styles/auth.css";
import "./styles/public.css";
import "./styles/polish.css";
import "./styles/filters.css";
import "./styles/dashboard.css";
import "./styles/landing.css";
import "./styles/home.css";
import "./styles/careers.css";
import "./styles/internships.css";
import "./styles/scholarship.css";
import "./styles/loading.css";
import "./styles/control-center.css";
import "./styles/dashboard-ui.css";
import "./styles/connection.css";
import "./styles/errors.css";
import { startConnectivity } from "./lib/connectivity";
import { initBrandLoading } from "./shared/lib/brandLoading";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found.");
}

initBrandLoading();
// Before the first render, so TanStack Query follows the API's reachability
// from the very first query (lib/connectivity.ts).
startConnectivity();

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
