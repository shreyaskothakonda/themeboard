// Surgical edits to JSON text. Theme files are often hand formatted (compact
// one-line objects next to expanded ones), so rewriting a whole file would turn a
// one-value change into a noisy diff. These helpers change only the bytes of the
// value being edited and keep everything else exactly as it was.

class JsonSyntax extends Error {}

/** Parse JSON keeping the source range of every value. Offset skips a leading comment. */
export function parseRanges(text, offset = 0) {
  let i = offset
  const fail = () => {
    throw new JsonSyntax(`Unexpected character at position ${i}`)
  }
  const ws = () => {
    while (i < text.length && /\s/.test(text[i])) i++
  }
  const str = () => {
    const from = i
    i++
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
    if (text[i] !== '"') fail()
    i++
    return JSON.parse(text.slice(from, i))
  }
  const value = () => {
    ws()
    const start = i
    const c = text[i]
    if (c === '{') {
      i++
      const members = []
      ws()
      if (text[i] === '}') {
        i++
        return { kind: 'object', start, end: i, members }
      }
      for (;;) {
        ws()
        if (text[i] !== '"') fail()
        const keyStart = i
        const key = str()
        ws()
        if (text[i] !== ':') fail()
        i++
        members.push({ key, keyStart, value: value() })
        ws()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === '}') {
          i++
          break
        }
        fail()
      }
      return { kind: 'object', start, end: i, members }
    }
    if (c === '[') {
      i++
      ws()
      if (text[i] === ']') {
        i++
        return { kind: 'array', start, end: i }
      }
      for (;;) {
        value()
        ws()
        if (text[i] === ',') {
          i++
          continue
        }
        if (text[i] === ']') {
          i++
          break
        }
        fail()
      }
      return { kind: 'array', start, end: i }
    }
    if (c === '"') {
      str()
      return { kind: 'string', start, end: i }
    }
    const m = /-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null/y
    m.lastIndex = i
    const hit = m.exec(text)
    if (!hit) fail()
    i += hit[0].length
    return { kind: 'literal', start, end: i }
  }
  const root = value()
  ws()
  if (i !== text.length) fail()
  return root
}

const lineIndent = (text, pos) => {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  return text.slice(lineStart).match(/^[ \t]*/)[0]
}

/** JSON for a value placed at the given indent, continuation lines indented to match. */
function renderValue(value, unit, indent, eol, multiline) {
  if (!multiline || typeof value !== 'object' || value === null) return JSON.stringify(value)
  return JSON.stringify(value, null, unit).split('\n').join(eol + indent)
}

/**
 * Set the value at `path`, or remove it when value is undefined. Missing objects
 * along the path are created. Returns the new text; throws if the path runs
 * through something that is not an object.
 */
export function editJsonText(text, path, value, { offset = 0, unit = '  ' } = {}) {
  const root = parseRanges(text, offset)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'

  let node = root
  let depth = 0
  let parentMember = null
  while (depth < path.length) {
    if (node.kind !== 'object') throw new JsonSyntax(`"${path[depth - 1]}" is not an object`)
    const idx = node.members.findIndex((m) => m.key === path[depth])
    if (idx === -1) break
    parentMember = { object: node, index: idx }
    node = node.members[idx].value
    depth++
  }

  if (depth === path.length) {
    if (value === undefined) return removeMember(text, parentMember.object, parentMember.index)
    return text.slice(0, node.start) + renderValue(value, unit, lineIndent(text, node.start), eol, true) + text.slice(node.end)
  }
  if (value === undefined) return text
  if (node.kind !== 'object') throw new JsonSyntax(`"${path[depth - 1]}" is not an object`)

  // Build { missingKey: { ... value } } for the part of the path that does not exist yet.
  let nested = value
  for (let k = path.length - 1; k > depth; k--) nested = { [path[k]]: nested }
  const key = JSON.stringify(path[depth])
  const inside = text.slice(node.start, node.end)
  const multiline = inside.includes('\n')
  const members = node.members

  if (!members.length) {
    const base = lineIndent(text, node.start)
    const inner = base + unit
    const body = `${key}: ${renderValue(nested, unit, inner, eol, true)}`
    return text.slice(0, node.start) + `{${eol}${inner}${body}${eol}${base}}` + text.slice(node.end)
  }
  const last = members[members.length - 1]
  if (multiline) {
    const memberIndent = lineIndent(text, last.keyStart)
    const body = `${key}: ${renderValue(nested, unit, memberIndent, eol, true)}`
    return text.slice(0, last.value.end) + `,${eol}${memberIndent}${body}` + text.slice(last.value.end)
  }
  return text.slice(0, last.value.end) + `, ${key}: ${renderValue(nested, unit, '', eol, false)}` + text.slice(last.value.end)
}

function removeMember(text, object, index) {
  const m = object.members
  if (m.length === 1) {
    return text.slice(0, object.start) + '{}' + text.slice(object.end)
  }
  if (index < m.length - 1) return text.slice(0, m[index].keyStart) + text.slice(m[index + 1].keyStart)
  return text.slice(0, m[index - 1].value.end) + text.slice(m[index].value.end)
}
