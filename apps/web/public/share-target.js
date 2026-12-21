// Receives files shared with the installed app ("Share" on Android, see
// share_target in the manifest, vite.config.ts). The generated service worker
// loads this script with importScripts before its own routes, so it sees the
// share first; Workbox only handles GET requests and leaves this POST alone.
//
// Nothing is uploaded here. The files wait in their own cache until the page
// /teilen shows them and the signed-in user clicks to upload or discard them.
// Any website can send a form to /teilen as well, so this script trusts
// nothing in the request: it keeps at most a few files of limited size, never
// uses their names as paths and replaces whatever an earlier share left.
//
// The page reads the same cache in apps/web/src/lib/shared-files.ts; both
// sides are tested together in shared-files.test.ts.
;(() => {
  const cacheName = 'postfuchs-geteilt'
  const sharePath = '/teilen'
  const metaPath = '/teilen/geteilt.json'
  const filePath = '/teilen/datei/'
  // The limits of the uploads: 50 MB per PDF (maxUploadBytes), 20 photos and
  // 100 MB per letter (maxPhotoPages, maxPhotoUploadBytes).
  const maxFiles = 20
  const maxFileBytes = 50 * 1024 * 1024
  const maxTotalBytes = 100 * 1024 * 1024
  const maxNameLength = 200
  // Names of refused files shown on the page; more are refused silently.
  const maxSkipped = 50

  // One share at a time: a second one waits until the first is stored
  // completely, so the cache never mixes the list of one with the files of
  // another. The later share wins.
  let queue = Promise.resolve()

  /**
   * A name for display only: control characters and invisible or
   * direction-changing format characters removed (they could make an .exe
   * name look like a PDF), length capped.
   */
  function cleanName(name) {
    const clean = String(name)
      .replace(
        // eslint-disable-next-line no-control-regex
        /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,
        '',
      )
      .trim()
      .slice(0, maxNameLength)
    return clean || 'datei'
  }

  async function emptyCache() {
    await self.caches.delete(cacheName)
    return self.caches.open(cacheName)
  }

  async function store(form) {
    const cache = await emptyCache()
    const origin = self.location.origin
    const files = []
    const skipped = []
    let total = 0
    const skip = (name, reason) => {
      if (skipped.length < maxSkipped) skipped.push({ name, reason })
    }
    for (const entry of form.getAll('files')) {
      if (typeof entry === 'string') continue
      const name = cleanName(entry.name)
      if (entry.size === 0) skip(name, 'empty')
      else if (entry.size > maxFileBytes) skip(name, 'too-large')
      else if (files.length >= maxFiles || total + entry.size > maxTotalBytes)
        skip(name, 'too-many')
      else {
        const key = `${filePath}${files.length}`
        await cache.put(
          new Request(new URL(key, origin).href),
          new Response(entry, {
            headers: {
              'Content-Type': entry.type || 'application/octet-stream',
            },
          }),
        )
        files.push({ key, name, type: entry.type, size: entry.size })
        total += entry.size
      }
    }
    const text = ['title', 'text', 'url'].some((field) => {
      const value = form.get(field)
      return typeof value === 'string' && value.trim() !== ''
    })
    // Written last: the page shows nothing until the share is complete.
    await writeMeta(cache, { files, skipped, text, failed: false })
  }

  async function writeMeta(cache, share) {
    await cache.put(
      new Request(new URL(metaPath, self.location.origin).href),
      new Response(
        JSON.stringify({
          version: 1,
          // Tells the page whether the share it shows is still the one here.
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
          sharedAt: new Date().toISOString(),
          ...share,
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    )
  }

  function receive(request) {
    const done = queue.then(() => storeOrMark(request))
    queue = done
    // 303: the browser opens the page with GET, so reloading it does not
    // send the files again.
    return done.then(() =>
      Response.redirect(new URL(sharePath, self.location.origin).href, 303),
    )
  }

  async function storeOrMark(request) {
    try {
      await store(await request.formData())
    } catch {
      // E.g. a body that is not a form, or storage full. The page then says
      // that the share did not arrive; nothing about its content is logged.
      try {
        await writeMeta(await emptyCache(), {
          files: [],
          skipped: [],
          text: false,
          failed: true,
        })
      } catch {
        // Without storage the page shows that nothing is waiting.
      }
    }
  }

  self.addEventListener('fetch', (event) => {
    const { request } = event
    if (request.method !== 'POST') return
    const url = new URL(request.url)
    if (url.origin !== self.location.origin || url.pathname !== sharePath)
      return
    event.respondWith(receive(request))
  })
})()
