import { isTauri } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { tr } from "../i18n";

export async function copyText(text: string): Promise<void> {
  if (isTauri()) {
    await writeText(text);
    return;
  }
  if (!navigator.clipboard?.writeText) {
    throw new Error(tr("shared.clipboardUnsupportedInThisEnvironment"));
  }
  await navigator.clipboard.writeText(text);
}

export async function pasteText(): Promise<string> {
  if (isTauri()) {
    let nativeError: unknown;
    try {
      const text = await readText();
      if (text?.trim()) return text;
    } catch (error) {
      nativeError = error;
    }
    // A native backend may report no text while the WebView can still read it.
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
    throw nativeError ?? new Error(tr("shared.clipboardReadingIsUnavailableHere"));
  }
  if (!navigator.clipboard?.readText) {
    throw new Error(tr("shared.clipboardReadingIsUnavailableHere"));
  }
  return await navigator.clipboard.readText();
}
