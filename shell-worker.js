// Vite substitutes the exact static URLs and content hashes at build time.
const assets = self.shellAssets
const prefix = 'user-glossary-shell-'
const version = prefix + self.shellVersion
// A terminated install may leave a bucket without a usable shell. Only
// reuse a complete copy bound to this exact build, including on rollback.
async function complete(cache) {
  if ((await cache.keys()).length !== Object.keys(assets).length) return false
  for (const [path, integrity] of Object.entries(assets)) {
    const response = await cache.match(path)
    if (!response?.ok || response.type !== 'basic') return false
    const hash = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
    if ('sha256-' + btoa(String.fromCharCode(...new Uint8Array(hash))) !== integrity) return false
  }
  return true
}

async function install() {
  if (await caches.has(version)) {
    if (await complete(await caches.open(version))) return
    await caches.delete(version)
  }
  try {
    // addAll commits the entire verified request set in one cache operation.
    const requests = Object.entries(assets).map(
      ([path, integrity]) =>
        new Request(path, {
          mode: 'same-origin',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          integrity,
        }),
    )
    const cache = await caches.open(version)
    await cache.addAll(requests)
    if (!(await complete(cache))) throw new Error('Shell unavailable')
  } catch (error) {
    await caches.delete(version)
    throw error
  }
}

self.addEventListener('install', (event) => event.waitUntil(install()))
// Let the browser wait until all clients of the previous worker have gone.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(prefix) && /^[a-f0-9]{64}$/.test(key.slice(prefix.length)) && key !== version)
          await caches.delete(key)
      // Include first-visit tabs in the next update’s waiting lifecycle.
      await self.clients.claim()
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
