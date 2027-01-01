import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_VERSION, APP_VERSION_LABEL, formatAppVersion } from '../../src/domain/version'

describe('centralized application version', () => {
  it('matches package.json and package-lock.json as the single release source', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string }
    const lock = JSON.parse(
      readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'),
    ) as { version: string; packages: { '': { version: string } } }

    expect(pkg.version).toBe('2.1.2')
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages[''].version).toBe(pkg.version)
    expect(APP_VERSION).toBe(pkg.version)
    expect(APP_VERSION_LABEL).toBe(`v${pkg.version}`)
  })

  it('formats valid semantic versions and rejects malformed inputs', () => {
    expect(formatAppVersion('2.1.2')).toBe('v2.1.2')
    expect(formatAppVersion('v2.1.2')).toBe('v2.1.2')
    expect(formatAppVersion(' V2.1.2-rc.1 ')).toBe('v2.1.2-rc.1')
    expect(() => formatAppVersion('')).toThrow(/Invalid application version/)
    expect(() => formatAppVersion('   ')).toThrow(/Invalid application version/)
    expect(() => formatAppVersion('2.1')).toThrow(/Invalid application version/)
    expect(() => formatAppVersion('latest')).toThrow(/Invalid application version/)
  })
})
