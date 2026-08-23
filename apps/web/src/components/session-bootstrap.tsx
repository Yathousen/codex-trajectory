"use client";

import { useEffect, useState } from "react";
import {
  BROWSER_CAPABILITY_STORAGE_KEY,
  isBrowserCapabilityFormat,
} from "@codex-trajectory/shared/browser-capability";
import { TrajectoryViewer } from "./trajectory/trajectory-viewer";

function removeFragment(): void {
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
}

export function SessionBootstrap() {
  const [browserCapability, setBrowserCapability] = useState<string | null>(null);
  const [message, setMessage] = useState("Restart the local launcher so it can open an authorized viewer tab.");

  useEffect(() => {
    const fragmentCapability = new URLSearchParams(window.location.hash.slice(1)).get("token");
    let storedCapability: string | null = null;

    try {
      storedCapability = window.sessionStorage.getItem(BROWSER_CAPABILITY_STORAGE_KEY);
    } catch {
      // The fragment can still authorize this page when session storage is unavailable.
    }

    const capability = fragmentCapability ?? storedCapability;
    if (!isBrowserCapabilityFormat(capability)) {
      if (fragmentCapability !== null) {
        removeFragment();
        queueMicrotask(() => setMessage("The viewer access link is invalid."));
      }
      return;
    }

    if (fragmentCapability !== null) {
      try {
        window.sessionStorage.setItem(BROWSER_CAPABILITY_STORAGE_KEY, capability);
      } catch {
        // Keep the capability only in component state for this page lifetime.
      }
      removeFragment();
    }
    queueMicrotask(() => setBrowserCapability(capability));
  }, []);

  if (browserCapability) return <TrajectoryViewer browserCapability={browserCapability} />;

  return (
    <main className="trajectory-shell">
      <div className="source-error">
        <strong>Viewer access required</strong>
        <span>{message}</span>
      </div>
    </main>
  );
}
