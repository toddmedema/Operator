import { createRoot } from "react-dom/client";
import "./quiet";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { App } from "./ui/App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary fallback={<div className="center">Something went wrong. Reload the page to try again.</div>}>
    <App />
  </ErrorBoundary>,
);
