/** Platform-independent file export seam (Blob download today; Tauri fs/dialog in V3). */
export function downloadExportFile(content: string | Uint8Array, filename: string): void {
  const bytes = typeof content === 'string' ? content : new Uint8Array(content)
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
