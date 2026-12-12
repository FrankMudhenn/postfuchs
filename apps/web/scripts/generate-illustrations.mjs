import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

// Pictures of the fox inside the pages, made from the originals in
// assets/branding/. Each is twice as wide as it is shown, for sharp
// pictures on high-density screens.
const branding = new URL('../../../assets/branding/', import.meta.url)
const assets = new URL('../src/assets/', import.meta.url)

const pictures = [
  // Shown at 28px in the header.
  { from: 'icon.png', to: 'header-fox.webp', width: 56 },
  // Shown at up to 260px (system status, sign-in, about).
  { from: 'maskottchen.png', to: 'mascot.webp', width: 400 },
  // Empty states and the page that was not found, shown at 240px.
  { from: 'nichts-zu-bezahlen.png', to: 'nothing-to-pay.webp', width: 480 },
  { from: 'noch-keine-briefe.png', to: 'no-letters.webp', width: 480 },
  { from: 'suche-ohne-treffer.png', to: 'no-results.webp', width: 480 },
  { from: 'seite-nicht-gefunden.png', to: 'page-not-found.webp', width: 480 },
  // Small pictures next to a message, shown at 112px and 64px.
  { from: 'sicherung-in-ordnung.png', to: 'backup-ok.webp', width: 224 },
  { from: 'privat.png', to: 'private-letter.webp', width: 128 },
]

await Promise.all(
  pictures.map(({ from, to, width }) =>
    sharp(fileURLToPath(new URL(from, branding)))
      .resize({ width })
      .webp({ quality: 84 })
      .toFile(fileURLToPath(new URL(to, assets))),
  ),
)
