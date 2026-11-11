import { Buffer } from "buffer";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@near-wallet-selector/modal-ui/styles.css";
import "./index.css";
import App from "./App.tsx";

if (!("Buffer" in globalThis)) {
  Object.assign(globalThis, { Buffer });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
