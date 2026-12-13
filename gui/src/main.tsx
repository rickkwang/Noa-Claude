import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./App"
import { ErrorBoundary } from "./components/ErrorBoundary"
import "./styles/noa.css"
import { trackScrollActivity } from "./scrollActivity"

// A build can inherit NODE_ENV=development. Only the Vite server may load local artwork.
declare const __NOA_DEV_SERVER__: boolean
if (__NOA_DEV_SERVER__) await import("./system7Assets")

// Inside the Electron shell the titlebar is hidden-inset: Noa's CSS reads data-desktop to clear the traffic lights.
if (navigator.userAgent.includes("Electron")) {
  document.documentElement.dataset.desktop = "true"
  if (navigator.platform.includes("Mac")) document.documentElement.dataset.nativeMacWindow = "true"
}

if (navigator.platform.startsWith("Linux")) document.documentElement.dataset.platformLinux = "true"

trackScrollActivity()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary title="Noa ran into an unexpected error" fullScreen>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
