import { expect, test } from 'vitest'
import { AdminApiError, AuthUnavailableError, explain, StaleSessionError } from '../../src/api'

test('unexpected nullish and non-string API errors are safe', () => {
  for (const value of [null, undefined, 42, { message: [] }, { message: 2, code: '23514' }])
    expect(explain(value)).toMatch(/Check/)
})

test('R4/R5: explain preserves membership, admin permission, auth unavailability, and stale session distinctions', () => {
  expect(explain({ code: '42501', message: 'Administrator permission required' })).toBe(
    'Administrator permission required',
  )
  expect(explain({ code: '42501', message: 'Membership required' })).toMatch(/Access denied/)
  expect(explain(new AdminApiError('Access denied. Membership is inactive.', 403))).toBe(
    'Access denied. Membership is inactive.',
  )
  expect(explain(new AdminApiError('Administrator permission required.', 403))).toBe(
    'Administrator permission required.',
  )
  expect(explain(new AuthUnavailableError())).toMatch(/Authentication service temporarily unavailable/)
  expect(explain(new StaleSessionError())).toBe('')
})
