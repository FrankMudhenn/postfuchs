import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const branding = new URL('../../../assets/branding/', import.meta.url)
const publicDir = new URL('../public/', import.meta.url)
const icon = sharp(fileURLToPath(new URL('icon.png', branding)))
const background = '#10243b'

const png = (size) => icon.clone().resize(size, size).png()

await Promise.all([
  png(192).toFile(fileURLToPath(new URL('icon-192.png', publicDir))),
  png(512).toFile(fileURLToPath(new URL('icon-512.png', publicDir))),
  png(180)
    .flatten({ background })
    .toFile(fileURLToPath(new URL('apple-touch-icon.png', publicDir))),
  // A 288px square fits inside the central 80% safe circle of a 512px maskable icon.
  icon
    .clone()
    .resize(288, 288)
    .flatten({ background })
    .extend({ top: 112, bottom: 112, left: 112, right: 112, background })
    .png()
    .toFile(fileURLToPath(new URL('icon-maskable-512.png', publicDir))),
])

const sizes = [16, 32, 48]
const frames = await Promise.all(sizes.map((size) => png(size).toBuffer()))
const header = Buffer.alloc(6 + sizes.length * 16)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)

let offset = header.length
for (const [index, frame] of frames.entries()) {
  const entry = 6 + index * 16
  header[entry] = sizes[index]
  header[entry + 1] = sizes[index]
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(frame.length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += frame.length
}

await writeFile(
  new URL('favicon.ico', publicDir),
  Buffer.concat([header, ...frames]),
)
