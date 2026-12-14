import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ToastHost } from "./components/Toast";
import "./index.css";
import { registerServiceWorker } from "./lib/offline/registerSW";
import { showToast } from "./lib/toast";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
    <ToastHost />
  </React.StrictMode>,
);

registerServiceWorker((apply) => {
  showToast({
    message: "A new version of CityWater is available.",
    tone: "info",
    ttl: 6000,
  });
  window.dispatchEvent(new CustomEvent("citywater:sw-update", { detail: { apply } }));
});
