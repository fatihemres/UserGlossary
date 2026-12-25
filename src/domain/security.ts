export const TURNSTILE_SCRIPT_ORIGIN = 'https://challenges.cloudflare.com'
export const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
export const TURNSTILE_SCRIPT_LOAD_TIMEOUT_MS = 10_000
/** Cloudflare Turnstile flexible/normal widgets require at least 300px of container width. */
export const TURNSTILE_FLEXIBLE_MIN_WIDTH = 300

const SITE_KEY_RE = /^[0-9A-Za-z_-]{10,128}$/
const SITE_KEY_PLACEHOLDER_RE =
  /(REPLACE_ME|PUBLIC_SITE_KEY|YOUR_SITE_KEY|PLACEHOLDER|CHANGEME|EXAMPLE_SITE_KEY)/i

export function resolveTurnstileWidgetSize(containerWidth: number): 'compact' | 'flexible' {
  return Number.isFinite(containerWidth) &&
    containerWidth > 0 &&
    containerWidth < TURNSTILE_FLEXIBLE_MIN_WIDTH
    ? 'compact'
    : 'flexible'
}

/**
 * Validates and normalizes a public Cloudflare Turnstile site key.
 * Returns null when Turnstile is intentionally unconfigured (e.g. local dev without credentials).
 * Throws when a malformed or placeholder value (including the .env.example placeholder) is supplied
 * during build validation.
 */
export function resolveTurnstileSiteKey(raw: string | undefined, strict = false): string | null {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return null
  if (SITE_KEY_PLACEHOLDER_RE.test(value) || !SITE_KEY_RE.test(value)) {
    if (strict) {
      throw new Error('Use a valid public Cloudflare Turnstile site key only.')
    }
    return null
  }
  return value
}

/**
 * Builds the narrow Content-Security-Policy header for User Glossary.
 * Allows https://challenges.cloudflare.com strictly for script-src and frame-src
 * only when Cloudflare Turnstile is configured for the target environment.
 */
export function buildCspHeader(options: {
  supabaseOrigin?: string
  turnstileEnabled: boolean
  e2eScreenshotStyleHash?: string
}): string {
  const { supabaseOrigin, turnstileEnabled, e2eScreenshotStyleHash = '' } = options
  const directives = [
    "default-src 'none'",
    turnstileEnabled
      ? `script-src 'self' ${TURNSTILE_SCRIPT_ORIGIN}`
      : "script-src 'self'",
    "style-src 'self'" + e2eScreenshotStyleHash,
    "worker-src 'self'",
    "manifest-src 'self'",
    "img-src 'self' data:",
    ...(turnstileEnabled ? [`frame-src ${TURNSTILE_SCRIPT_ORIGIN}`] : []),
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "connect-src 'self'" + (supabaseOrigin ? ' ' + supabaseOrigin : ''),
  ]
  return directives.join('; ')
}

/**
 * Maps Supabase Auth sign-in failures to sanitized, anti-enumeration messages
 * while clearly distinguishing rate limits and CAPTCHA verification failures.
 */
export function classifySignInError(error: unknown): {
  message: string
  isRateLimit: boolean
  isCaptcha: boolean
} {
  const err = (error ?? {}) as { status?: unknown; code?: unknown; message?: unknown }
  const status = typeof err.status === 'number' ? err.status : 0
  const code = typeof err.code === 'string' ? err.code.toLowerCase() : ''
  const raw = typeof err.message === 'string' ? err.message.toLowerCase() : ''

  if (
    status === 429 ||
    code === 'over_request_rate_limit' ||
    raw.includes('rate limit') ||
    raw.includes('too many requests')
  ) {
    return {
      message: 'Too many sign-in attempts. Wait a moment and try again.',
      isRateLimit: true,
      isCaptcha: false,
    }
  }

  if (
    code === 'captcha_failed' ||
    raw.includes('captcha') ||
    raw.includes('turnstile')
  ) {
    return {
      message: 'Security verification failed or expired. Complete the check again.',
      isRateLimit: false,
      isCaptcha: true,
    }
  }

  return {
    message: 'Sign-in failed. Check your credentials and connection.',
    isRateLimit: false,
    isCaptcha: false,
  }
}
