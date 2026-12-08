import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editJsonText, parseRanges } from '../src/jsonedit.js'

const edit = (text, path, value, opts) => editJsonText(text, path, value, opts)

test('replacing a value changes only that value', () => {
  const text = '{\n  "a": { "x": 1, "y": "keep" },\n  "b": [1,\n 2]\n}\n'
  assert.equal(edit(text, ['a', 'x'], 9), '{\n  "a": { "x": 9, "y": "keep" },\n  "b": [1,\n 2]\n}\n')
  assert.equal(edit(text, ['a', 'y'], 'it\'s "quoted" ’'), '{\n  "a": { "x": 1, "y": "it\'s \\"quoted\\" ’" },\n  "b": [1,\n 2]\n}\n')
})

test('adding a key to an inline object stays inline', () => {
  const text = '{ "s": { "type": "link", "settings": { "label": "A" } } }'
  assert.equal(edit(text, ['s', 'settings', 'url'], '/x'), '{ "s": { "type": "link", "settings": { "label": "A", "url": "/x" } } }')
})

test('adding a key to a multi-line object matches its indentation', () => {
  const text = '{\n    "s": {\n        "settings": {\n            "a": 1\n        }\n    }\n}\n'
  assert.equal(
    edit(text, ['s', 'settings', 'b'], true, { unit: '    ' }),
    '{\n    "s": {\n        "settings": {\n            "a": 1,\n            "b": true\n        }\n    }\n}\n',
  )
})

test('adding to an empty object expands it with the right indent', () => {
  const text = '{\n  "hero": {\n    "type": "hero",\n    "settings": {}\n  }\n}\n'
  assert.equal(
    edit(text, ['hero', 'settings', 'heading'], 'Hi'),
    '{\n  "hero": {\n    "type": "hero",\n    "settings": {\n      "heading": "Hi"\n    }\n  }\n}\n',
  )
})

test('missing intermediate objects are created', () => {
  const text = '{\n  "hero": {\n    "type": "hero"\n  }\n}\n'
  assert.equal(
    edit(text, ['hero', 'settings', 'heading'], 'Hi'),
    '{\n  "hero": {\n    "type": "hero",\n    "settings": {\n      "heading": "Hi"\n    }\n  }\n}\n',
  )
  assert.equal(edit('{ "hero": { "type": "hero" } }', ['hero', 'settings', 'n'], 3), '{ "hero": { "type": "hero", "settings": {"n":3} } }')
})

test('removing a key handles first, middle, last and only members', () => {
  const multi = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n'
  assert.equal(edit(multi, ['a'], undefined), '{\n  "b": 2,\n  "c": 3\n}\n')
  assert.equal(edit(multi, ['b'], undefined), '{\n  "a": 1,\n  "c": 3\n}\n')
  assert.equal(edit(multi, ['c'], undefined), '{\n  "a": 1,\n  "b": 2\n}\n')
  assert.equal(edit('{\n  "a": { "x": 1 }\n}\n', ['a', 'x'], undefined), '{\n  "a": {}\n}\n')
  assert.equal(edit('{ "a": 1, "b": 2 }', ['b'], undefined), '{ "a": 1 }')
  assert.equal(edit('{ "a": 1 }', ['zzz'], undefined), '{ "a": 1 }', 'removing something absent is a no-op')
})

test('adding then removing a key restores the exact original text', () => {
  for (const text of [
    '{\n  "s": {\n    "settings": {}\n  }\n}\n',
    '{\n  "s": {\n    "settings": {\n      "a": 1\n    }\n  }\n}\n',
    '{ "s": { "settings": { "a": 1 } } }',
    '{\r\n  "s": {\r\n    "settings": {\r\n      "a": 1\r\n    }\r\n  }\r\n}\r\n',
  ]) {
    const added = edit(text, ['s', 'settings', 'tmp'], 'x')
    assert.notEqual(added, text)
    assert.equal(edit(added, ['s', 'settings', 'tmp'], undefined), text)
  }
})

test('CRLF files stay CRLF', () => {
  const out = edit('{\r\n  "a": {}\r\n}\r\n', ['a', 'k'], 1)
  assert.ok(!/[^\r]\n/.test(out), 'every newline is CRLF')
})

test('a comment header is skipped with offset', () => {
  const header = '/*\n * generated\n */\n'
  const out = edit(`${header}{\n  "a": 1\n}\n`, ['a'], 2, { offset: header.length })
  assert.equal(out, `${header}{\n  "a": 2\n}\n`)
})

test('bad json and non-object paths are refused', () => {
  assert.throws(() => parseRanges('{"a": }'), /Unexpected/)
  assert.throws(() => parseRanges('{"a": 1} extra'), /Unexpected/)
  assert.throws(() => edit('{ "a": 1 }', ['a', 'b'], 2), /not an object/)
})

test('parseRanges understands escapes, nesting, numbers and literals', () => {
  const text = '{"a":"x\\"y","b":[1,-2.5e3,{"c":null}],"d":true}'
  const root = parseRanges(text)
  assert.equal(root.members.length, 3)
  assert.equal(text.slice(root.members[2].value.start, root.members[2].value.end), 'true')
})
