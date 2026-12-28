/**
 * The keys as they are printed on this reader's keyboard.
 *
 * One answer for every place that names a shortcut: the header's button said
 * "Ctrl K" while the page under it said "⌘K".
 */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** `shortcut('K')` is "⌘K" on a Mac and "Ctrl K" everywhere else. */
export function shortcut(key: string, mac: boolean = isMac): string {
  return mac ? `⌘${key}` : `Ctrl ${key}`
}
