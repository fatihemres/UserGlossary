import { expect, test } from 'vitest'
import { explain } from '../../src/api'

test('unexpected nullish and non-string API errors are safe', () => {
  for (const value of [null, undefined, 42, { message: [] }, { message: 2, code: '23514' }])
    expect(explain(value)).toMatch(/Check/)
})
