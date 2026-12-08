import { readFile, writeFile, rename, readdir } from 'node:fs/promises'
import path from 'node:path'
import { editJsonText } from './jsonedit.js'

// Reading and writing a theme's JSON files (templates, section groups, theme
// settings) without disturbing anything the user did not touch.

const COMMENT = /^\s*\/\*[\s\S]*?\*\/\s*/
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_UNDO = 100

export class EditError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

/** Parse a theme JSON file, remembering its comment header and indentation. */
export function parseThemeJson(text) {
  const header = (text.match(COMMENT) || [''])[0]
  const body = text.slice(header.length)
  let data
  try {
    data = JSON.parse(body)
  } catch (err) {
    throw new EditError(`Not valid JSON: ${err.message}`)
  }
  const indent = (body.match(/\n([ \t]+)"/) || [null, '  '])[1]
  return { data, header, indent, trailingNewline: /\n$/.test(text) }
}

export function stringifyThemeJson({ data, header, indent, trailingNewline }) {
  return header + JSON.stringify(data, null, indent) + (trailingNewline ? '\n' : '')
}

/** Resolve a theme-relative path, refusing anything outside the theme folder. */
export function resolveInTheme(themeDir, rel) {
  if (typeof rel !== 'string' || !rel) throw new EditError('Missing file path')
  const root = path.resolve(themeDir)
  const abs = path.resolve(root, rel)
  if (!abs.startsWith(root + path.sep)) throw new EditError('That file is outside the theme folder', 403)
  return abs
}

const EDITABLE = [/^templates\/.+\.json$/, /^sections\/[^/]+\.json$/, /^config\/settings_data\.json$/]
const isEditable = (rel) => EDITABLE.some((re) => re.test(rel.split(path.sep).join('/'))) && !rel.includes('..')

const safeKey = (k) => typeof k === 'string' && k.length > 0 && !UNSAFE_KEYS.has(k)

// ---------- schema and translations ----------

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

const SCHEMA_TAG = /{%-?\s*schema\s*-?%}([\s\S]*?){%-?\s*endschema\s*-?%}/

export async function loadSchema(themeDir, kind, type) {
  if (!safeKey(type) || /[\\/]/.test(type)) return null
  const text = await readText(path.join(themeDir, kind, `${type}.liquid`))
  if (!text) return null
  const m = text.match(SCHEMA_TAG)
  if (!m) return null
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

async function loadLocale(themeDir) {
  let files
  try {
    files = await readdir(path.join(themeDir, 'locales'))
  } catch {
    return {}
  }
  const pick = files.find((f) => f.endsWith('.default.schema.json')) || files.find((f) => f === 'en.default.schema.json')
  if (!pick) return {}
  try {
    return parseThemeJson(await readFile(path.join(themeDir, 'locales', pick), 'utf8')).data
  } catch {
    return {}
  }
}

const titleCase = (s) => String(s).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())

function makeTranslate(locale) {
  return (value) => {
    if (typeof value !== 'string' || !value.startsWith('t:')) return value
    const key = value.slice(2)
    let node = locale
    for (const part of key.split('.')) node = node && typeof node === 'object' ? node[part] : undefined
    return typeof node === 'string' ? node : titleCase(key.split('.').slice(-2, -1)[0] === 'settings' ? key.split('.').pop() : key.split('.').slice(-2).join(' '))
  }
}

/** Settings a person can edit, with labels resolved and current values filled in. */
function describeSettings(schemaSettings = [], values = {}, tr) {
  return schemaSettings.map((s) => {
    const field = { type: s.type }
    if (s.id) {
      field.id = s.id
      field.label = tr(s.label) || titleCase(s.id)
      field.isSet = Object.prototype.hasOwnProperty.call(values, s.id)
      field.value = field.isSet ? values[s.id] : s.default ?? null
      if (s.default !== undefined) field.default = s.default
    } else {
      field.content = tr(s.content) || ''
    }
    if (s.info) field.info = tr(s.info)
    if (s.options) field.options = s.options.map((o) => ({ value: o.value, label: tr(o.label) }))
    for (const k of ['min', 'max', 'step', 'unit', 'placeholder']) if (s[k] !== undefined) field[k] = s[k]
    return field
  })
}

// ---------- reading ----------

async function readJsonFile(themeDir, rel) {
  const text = await readText(resolveInTheme(themeDir, rel))
  if (text === null) throw new EditError(`${rel} does not exist`, 404)
  return parseThemeJson(text)
}

/** Which JSON file holds a section, given the id Shopify put on its wrapper element. */
export async function locateSection(themeDir, template, domId) {
  const ident = String(domId || '').replace(/^shopify-section-/, '')
  const m = ident.match(/^(template|sections)--\d+__(.+)$/)
  if (!m) return { static: true, ident }
  const [, scope, key] = m
  if (scope === 'template') return { file: `templates/${template}.json`, key }
  let files = []
  try {
    files = (await readdir(path.join(themeDir, 'sections'))).filter((f) => f.endsWith('.json'))
  } catch {}
  for (const f of files) {
    const { data } = parseThemeJson((await readText(path.join(themeDir, 'sections', f))) || '{}')
    if (data.sections && data.sections[key]) return { file: `sections/${f}`, key }
  }
  return { missing: true, ident }
}

export async function describeSection(themeDir, template, domId) {
  const where = await locateSection(themeDir, template, domId)
  if (where.static) {
    return { editable: false, reason: 'This section is placed directly in the layout, not in a JSON template, so its settings are not stored in a file this editor can change.' }
  }
  if (where.missing) return { editable: false, reason: 'Could not find this section in any section group file.' }

  const tr = makeTranslate(await loadLocale(themeDir))
  const file = await readJsonFile(themeDir, where.file).catch((err) => {
    throw err instanceof EditError && err.status === 404
      ? new EditError(`${where.file} is not a JSON template, so there is nothing to edit here.`, 404)
      : err
  })
  const section = file.data.sections && file.data.sections[where.key]
  if (!section) throw new EditError(`Section "${where.key}" is not in ${where.file}`, 404)

  const schema = (await loadSchema(themeDir, 'sections', section.type)) || {}
  const blockIds = Array.isArray(section.block_order) ? section.block_order : Object.keys(section.blocks || {})
  const blocks = []
  for (const id of blockIds) {
    const block = (section.blocks || {})[id]
    if (!block) continue
    let bschema = (schema.blocks || []).find((b) => b.type === block.type)
    if (!bschema || !bschema.settings) bschema = (await loadSchema(themeDir, 'blocks', block.type)) || bschema || {}
    blocks.push({
      id,
      type: block.type,
      name: tr(bschema.name) || titleCase(block.type),
      disabled: Boolean(block.disabled),
      settings: describeSettings(bschema.settings, block.settings || {}, tr),
    })
  }
  return {
    editable: true,
    file: where.file,
    abs: path.join(path.resolve(themeDir), where.file),
    key: where.key,
    type: section.type,
    name: tr(schema.name) || titleCase(section.type),
    disabled: Boolean(section.disabled),
    settings: describeSettings(schema.settings, section.settings || {}, tr),
    blocks,
  }
}

export async function describeThemeSettings(themeDir) {
  const tr = makeTranslate(await loadLocale(themeDir))
  const schemaText = await readText(path.join(themeDir, 'config', 'settings_schema.json'))
  if (!schemaText) return { groups: [] }
  const schema = parseThemeJson(schemaText).data
  const dataText = await readText(path.join(themeDir, 'config', 'settings_data.json'))
  let values = {}
  if (dataText) {
    const { data } = parseThemeJson(dataText)
    values = typeof data.current === 'string' ? (data.presets || {})[data.current] || {} : data.current || {}
  }
  const groups = (Array.isArray(schema) ? schema : [])
    .filter((g) => g.settings && g.settings.length)
    .map((g) => ({ name: tr(g.name), settings: describeSettings(g.settings, values, tr) }))
  return { groups, file: 'config/settings_data.json' }
}

// ---------- writing ----------

const undoStack = []

function checkPath(rel, p) {
  if (!Array.isArray(p) || !p.every(safeKey)) throw new EditError('Invalid setting path')
  if (rel === 'config/settings_data.json') {
    if (p.length === 2 && p[0] === 'current') return
    throw new EditError('Only theme settings can be edited in settings_data.json')
  }
  const n = p.length
  const ok =
    p[0] === 'sections' &&
    ((n === 4 && p[2] === 'settings') ||
      (n === 3 && p[2] === 'disabled') ||
      (n === 6 && p[2] === 'blocks' && p[4] === 'settings') ||
      (n === 5 && p[2] === 'blocks' && p[4] === 'disabled'))
  if (!ok) throw new EditError('That setting cannot be edited here')
}

/**
 * Set (or with value null, reset) one setting. Reads the file fresh each time so
 * edits made elsewhere (an editor, git) are never overwritten with stale data.
 */
export async function applyEdit(themeDir, { file: rel, path: p, value }) {
  if (!isEditable(rel)) throw new EditError('That file cannot be edited here', 403)
  checkPath(rel, p)
  const abs = resolveInTheme(themeDir, rel)
  const before = await readText(abs)
  if (before === null) throw new EditError(`${rel} does not exist`, 404)
  const doc = parseThemeJson(before)
  // `expected` is what the file must parse to after the edit. The text edit below is
  // checked against it, so a bug in the text editing can never write a wrong file.
  const expected = structuredClone(doc.data)

  let target = expected
  let route = p
  if (rel === 'config/settings_data.json') {
    // Some themes keep the active values under presets[<name>] instead of inline.
    route = typeof expected.current === 'string' ? ['presets', expected.current, p[1]] : p
    if (!expected.current) expected.current = {}
  }
  for (const k of route.slice(0, -1)) {
    const next = target[k]
    if (next === undefined && k === 'settings') target[k] = {}
    else if (next === undefined || typeof next !== 'object' || next === null) {
      throw new EditError(`"${k}" does not exist in ${rel}`, 404)
    }
    target = target[k]
  }
  const last = route[route.length - 1]
  if (value === null) delete target[last]
  else if (['string', 'number', 'boolean'].includes(typeof value)) target[last] = value
  else throw new EditError('Settings must be text, numbers or true/false')

  let after
  try {
    after = editJsonText(before, route, value === null ? undefined : value, { offset: doc.header.length, unit: doc.indent })
    const check = JSON.parse(after.slice(doc.header.length))
    if (JSON.stringify(check) !== JSON.stringify(expected)) throw new Error('result did not match the intended change')
  } catch (err) {
    throw new EditError(`Could not edit ${rel} safely, so nothing was written (${err.message})`, 500)
  }
  if (after === before) return { changed: false }
  const tmp = `${abs}.tc-tmp`
  await writeFile(tmp, after)
  await rename(tmp, abs)
  undoStack.push({ rel, abs, before, after })
  if (undoStack.length > MAX_UNDO) undoStack.shift()
  return { changed: true, file: rel, canUndo: true }
}

export async function undoEdit(themeDir) {
  const last = undoStack[undoStack.length - 1]
  if (!last) throw new EditError('Nothing to undo', 404)
  const current = await readText(last.abs)
  if (current !== last.after) {
    throw new EditError(`${last.rel} was changed outside themeboard since this edit, so it was not undone`, 409)
  }
  await writeFile(`${last.abs}.tc-tmp`, last.before)
  await rename(`${last.abs}.tc-tmp`, last.abs)
  undoStack.pop()
  return { file: last.rel, remaining: undoStack.length }
}

export const undoDepth = () => undoStack.length
