export const EDITABLE_DIAGRAM_TYPES = ['timeline', 'comparison']

export function isEditableDiagram(type) {
  return EDITABLE_DIAGRAM_TYPES.includes(type)
}

function cellText(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[\t\r\n ]+/g, ' ').trim() : ''
}

export function diagramTableRows({ type, data }) {
  if (!isEditableDiagram(type) || !Array.isArray(data)) return []
  const items = data.filter((item) => item && typeof item === 'object' && !Array.isArray(item))
  if (items.length === 0) return []
  if (type === 'timeline') {
    return [['일정', '항목'], ...items.map(({ date, label }) => [cellText(date), cellText(label)])]
  }
  const [first] = items
  return [
    ['항목', cellText(first.header_a) || '현재', cellText(first.header_b) || '개선'],
    ...items.map(({ label, a, b }) => [cellText(label), cellText(a), cellText(b)])
  ]
}
