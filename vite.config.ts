import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildCspHeader, resolveTurnstileSiteKey } from './src/domain/security.ts'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  for (const name of Object.keys(env)) {
    if (/(SECRET|SERVICE_ROLE)/i.test(name) && env[name]) {
      throw new Error(`Refusing to expose privileged environment variable ${name} in frontend build.`)
    }
  }
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (key && !/^sb_publishable_[\w-]+$/.test(key))
    throw new Error('Use a Supabase publishable key only.')
  const url = env.VITE_SUPABASE_URL
  if (url && !/^(https:\/\/[\w.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?\/?$/.test(url))
    throw new Error('Use the HTTPS project origin or loopback only.')
  const turnstileSiteKey = resolveTurnstileSiteKey(env.VITE_TURNSTILE_SITE_KEY, true)
  // Playwright WebKit inserts exactly this empty rule to synchronize screenshots.
  // Allow its hash only in the automated preview. Production stays self-only.
  const screenshot =
    mode === 'e2e' ? " 'sha256-" + createHash('sha256').update('body {}').digest('base64') + "'" : ''
  const headers = {
    'Content-Security-Policy': buildCspHeader({
      supabaseOrigin: url ? new URL(url).origin : undefined,
      turnstileEnabled: Boolean(turnstileSiteKey),
      e2eScreenshotStyleHash: screenshot,
    }),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  }
  const rules = {
    '/assets/*': 'public, max-age=31536000, immutable',
    '/': 'no-cache',
    '/index.html': 'no-cache',
    '/manifest.webmanifest': 'no-cache',
    '/sw.js': 'no-cache',
    '/icon-*.png': 'no-cache',
  }
  return {
    plugins: [
      react(),
      {
        name: 'static-shell',
        configurePreviewServer(server) {
          server.middlewares.use((req, res, next) => {
            for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
            res.setHeader(
              'Cache-Control',
              req.url?.startsWith('/assets/') ? rules['/assets/*'] : 'no-cache',
            )
            next()
          })
        },
        writeBundle({ dir }) {
          if (!dir) throw new Error('Missing build directory')
          const policy = [
            '/*',
            ...Object.entries(headers).map(([k, v]) => '  ' + k + ': ' + v),
            ...Object.entries(rules).map(([path, v]) => path + '\n  Cache-Control: ' + v),
          ].join('\n')
          writeFileSync(join(dir, '_headers'), policy + '\n')
          const paths = [
            // Pages redirects explicit index.html URLs. Cache only the canonical root.
            '/',
            '/manifest.webmanifest',
            '/icon-192.png',
            '/icon-512.png',
            ...readdirSync(join(dir, 'assets'))
              .filter((name) => /\.(js|css)$/.test(name))
              .map((name) => '/assets/' + name),
          ]
          const assets = Object.fromEntries(
            paths.map((path) => {
              const bytes = readFileSync(join(dir, path === '/' ? 'index.html' : path))
              return [path, 'sha256-' + createHash('sha256').update(bytes).digest('base64')]
            }),
          )
          const source = readFileSync('shell-worker.js', 'utf8')
          const version = createHash('sha256')
            .update(JSON.stringify(assets) + policy + source)
            .digest('hex')
          writeFileSync(
            join(dir, 'sw.js'),
            'self.shellVersion = "' +
              version +
              '"\nself.shellAssets = ' +
              JSON.stringify(assets) +
              '\n' +
              source,
          )
        },
      },
    ],
    build: { target: ['chrome110', 'edge110', 'safari16.4'] },
  }
})
