import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'

function protect({ middlewares }: Pick<ViteDevServer, 'middlewares'>) {
  middlewares.use((request, response, next) => {
    const path = request.url?.split('?', 1)[0]
    if (path !== '/api' && !path?.startsWith('/api/')) {
      response.setHeader('Content-Security-Policy', "frame-ancestors 'none'")
      response.setHeader('X-Frame-Options', 'DENY')
    }
    next()
  })
}

export const frameProtection: Plugin = {
  name: 'postfuchs-frame-protection',
  configureServer: protect,
  configurePreviewServer(server) {
    // Vite delegates the check for a built app to preview plugins.
    const outDir =
      server.config.environments.client?.build.outDir ??
      server.config.build.outDir
    if (!existsSync(resolve(server.config.root, outDir)))
      throw new Error('Die Oberfläche wurde noch nicht gebaut.')
    protect(server)
  },
}
