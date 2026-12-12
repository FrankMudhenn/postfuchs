// Test helper: reads a rendered GiroCode back with jsQR, an independent QR
// reader. Only tests import it.
import jsQR from 'jsqr'

const pixelsPerModule = 4

/**
 * Reads the rendered SVG back as a picture and decodes it with jsQR, an
 * independent QR reader. Returns the bytes as UTF-8 text, as banking apps do.
 */
export function scan(svg: Element) {
  const [, , width] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  const size = width ?? 0
  const dark = new Set<string>()
  const path = svg.querySelector('path')?.getAttribute('d') ?? ''
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/gu))
    dark.add(`${x} ${y}`)
  const pixels = size * pixelsPerModule
  const data = new Uint8ClampedArray(pixels * pixels * 4)
  for (let py = 0; py < pixels; py += 1)
    for (let px = 0; px < pixels; px += 1) {
      const isDark = dark.has(
        `${Math.floor(px / pixelsPerModule)} ${Math.floor(py / pixelsPerModule)}`,
      )
      const offset = (py * pixels + px) * 4
      data.fill(isDark ? 0 : 255, offset, offset + 3)
      data[offset + 3] = 255
    }
  const result = jsQR(data, pixels, pixels)
  if (!result) return null
  return new TextDecoder().decode(new Uint8Array(result.binaryData))
}
