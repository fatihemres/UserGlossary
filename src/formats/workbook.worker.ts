import { parseWorkbook } from './excel'
self.onmessage = ({ data }) => {
  try {
    self.postMessage({ grid: parseWorkbook(data.bytes, data.legacy) })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Invalid workbook.' })
  }
}
