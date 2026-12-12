export type ThemeChoice = 'light' | 'dark' | 'system'

// Keep the storage key and colors in sync with public/theme.js and index.html.
const storageKey = 'postfuchs-theme'
const themeColors = { light: '#fff8ef', dark: '#282a36' }

export function readThemeChoice(): ThemeChoice {
  try {
    const choice = localStorage.getItem(storageKey)
    return choice === 'light' || choice === 'dark' ? choice : 'system'
  } catch {
    return 'system'
  }
}

/** The choice the page currently shows, as set by public/theme.js or a save. */
export function appliedThemeChoice(): ThemeChoice {
  const theme = document.documentElement.dataset.theme
  return theme === 'light' || theme === 'dark' ? theme : 'system'
}

export function applyThemeChoice(choice: ThemeChoice): void {
  if (choice === 'system')
    document.documentElement.removeAttribute('data-theme')
  else document.documentElement.dataset.theme = choice

  for (const scheme of ['light', 'dark'] as const) {
    const meta = document.querySelector<HTMLMetaElement>(
      `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
    )
    if (meta) meta.content = themeColors[choice === 'system' ? scheme : choice]
  }
}

export function saveThemeChoice(choice: ThemeChoice): void {
  try {
    localStorage.setItem(storageKey, choice)
  } catch {
    // Apply the choice for this page even when storage is unavailable.
  }
  applyThemeChoice(choice)
}
