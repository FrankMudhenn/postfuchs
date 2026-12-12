import qrcode from 'qrcode-generator'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

/** Light modules around the code, as the QR standard asks for. */
const quietZone = 4

/**
 * The dark modules of the QR code for an EPC payload (GiroCode), row by row.
 * Error correction level M, as the EPC guidelines (EPC069-12) require.
 */
function giroCodeModules(payload: string): boolean[][] {
  // The library takes one byte per character (charCode & 0xff); the EPC
  // payload is UTF-8, so the bytes are handed over as a byte string.
  const bytes = new TextEncoder().encode(payload)
  const code = qrcode(0, 'M')
  code.addData(String.fromCharCode(...bytes), 'Byte')
  code.make()
  const size = code.getModuleCount()
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, column) => code.isDark(row, column)),
  )
}

/**
 * The GiroCode as an SVG, dark on white in every theme, so banking apps can
 * read it from the screen.
 */
export function GiroCode({ payload }: { payload: string }) {
  const { t } = useTranslation('payments')
  const modules = useMemo(() => giroCodeModules(payload), [payload])
  const size = modules.length + 2 * quietZone
  const path = modules
    .flatMap((row, y) =>
      row.map((dark, x) =>
        dark ? `M${x + quietZone} ${y + quietZone}h1v1h-1z` : '',
      ),
    )
    .join('')
  return (
    <svg
      role="img"
      aria-label={t('giroCode.label')}
      data-payload={payload}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="aspect-square w-full max-w-64"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
