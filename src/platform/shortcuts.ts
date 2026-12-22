/** Platform-independent shortcut helpers (Cmd on macOS/iOS, Ctrl elsewhere). */
export const isApplePlatform = /Mac|iPhone|iPad/.test(navigator.platform)

export function isSearchChord(event: KeyboardEvent): boolean {
  const modifier = isApplePlatform
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
  if (
    !modifier ||
    event.shiftKey ||
    event.altKey ||
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.key.toLowerCase() !== 'k' ||
    document.querySelector('dialog[open]')
  )
    return false
  if (
    event.target instanceof HTMLElement &&
    (event.target.isContentEditable ||
      event.target.closest('input, textarea, select, [role="textbox"]'))
  )
    return false
  return true
}
