/** Platform-independent clipboard seam (web Clipboard API today; Tauri plugin in V3). */
export async function writeClipboardText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}
