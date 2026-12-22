import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { platform } from "../api/api";

/** The household English library, shown by the Windows host over this page and below the title bar. */
export type LibraryTabState = { available: boolean; active: boolean };

let state: LibraryTabState = { available: false, active: false };
let connected = false;
const listeners = new Set<() => void>();

function publish(next: LibraryTabState | null | undefined) {
  if (!next || (next.available === state.available && next.active === state.active)) return;
  state = { available: Boolean(next.available), active: Boolean(next.active) };
  listeners.forEach((listener) => listener());
}

function connect() {
  if (connected || platform !== "windows") return;
  connected = true;
  listen<LibraryTabState>("hg:library-tab", (event) => publish(event.payload))
    .then(() => invoke<LibraryTabState>("library_tab"))
    .then(publish)
    .catch(() => {});
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => state;

export function useLibraryTab(): LibraryTabState {
  useEffect(connect, []);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function selectLibraryTab(active: boolean) {
  invoke<LibraryTabState>("library_tab", { select: active }).then(publish).catch(() => {});
}
