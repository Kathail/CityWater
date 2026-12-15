import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ToastHost } from "./components/Toast";
import "./index.css";
import { registerServiceWorker } from "./lib/offline/registerSW";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
    <ToastHost />
  </React.StrictMode>,
);

registerServiceWorker((apply) => {
  window.dispatchEvent(new CustomEvent("citywater:sw-update", { detail: { apply } }));
});
