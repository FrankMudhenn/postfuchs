// Runs before the app and its styles load. Keep in sync with src/lib/theme.ts.
;(function () {
  try {
    const choice = localStorage.getItem('postfuchs-theme')
    const explicit = choice === 'light' || choice === 'dark'
    const themeColors = { light: '#fff8ef', dark: '#282a36' }

    if (explicit) document.documentElement.dataset.theme = choice
    else document.documentElement.removeAttribute('data-theme')

    for (const scheme of ['light', 'dark']) {
      const meta = document.querySelector(
        `meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`,
      )
      if (meta) meta.content = themeColors[explicit ? choice : scheme]
    }
  } catch {
    // The HTML and CSS already default to the device's color scheme.
  }
})()
