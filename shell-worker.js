// Vite substitutes the exact static URLs and content hashes at build time.
const assets = self.shellAssets
const prefix = 'user-glossary-shell-'
const version = prefix + self.shellVersion
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(version)
      for (const [path, integrity] of Object.entries(assets)) {
        const response = await fetch(path, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          integrity,
        })
        if (!response.ok || response.type !== 'basic') throw new Error('Shell unavailable')
        await cache.put(path, response)
      }
    })(),
  )
})
self.addEventListener('message', (event) => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting())
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && key !== version) await caches.delete(key)
      // First install takes control on navigation. Never interrupt an open workspace.
    })(),
  )
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || request.headers.has('Authorization')) return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search || !Object.hasOwn(assets, url.pathname)) return
  event.respondWith(
    (async () => {
      const cached = await caches.match(url.pathname, { cacheName: version })
      return cached || fetch(request)
    })(),
  )
})
