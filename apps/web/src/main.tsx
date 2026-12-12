import { QueryClientProvider } from '@tanstack/react-query'
import i18n from 'i18next'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { App } from './app'
import { updateWatch } from './lib/app-update'
import { initI18n } from './lib/i18n'
import { createQueryClient } from './lib/query-client'
import { registerServiceWorker } from './lib/service-worker'
import './index.css'

registerServiceWorker()

void initI18n()
  .catch(() => initI18n('de'))
  .then(() => {
    const root = document.getElementById('root')
    if (!root) throw new Error(i18n.t('app.loadFailed'))
    const client = createQueryClient()
    updateWatch.start(client)
    const router = createBrowserRouter([{ path: '*', element: <App /> }])

    createRoot(root).render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </StrictMode>,
    )
  })
