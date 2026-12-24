// Themeboard viewer: every page of a Shopify theme on one pan and zoom board.
// Frames are same-origin iframes (the server proxies the dev server), so the
// viewer can measure them, reload them in place and forward gestures.

const DEVICES = {
  desktop: { label: 'Desktop', w: 1440, h: 900 },
  tablet: { label: 'Tablet', w: 820, h: 1180 },
  mobile: { label: 'Mobile', w: 390, h: 844 },
}
const ORDER = ['desktop', 'tablet', 'mobile']
const GAP = 80
const CLUSTER_GAP = 200
const ROW_GAP = 340
const GROUP_GAP = 420
const HEAD_GAP = 780 // room above a group for its name and the frame labels
const LABEL_CAP = 10
const MAX_ROW = 10000 // for desktop frames alone, wider when more screens are on
const MAX_FULL = 9000
const PAGE_ICONS = {
  index: 'home',
  'list-collections': 'grid',
  collection: 'grid',
  product: 'tag',
  cart: 'bag',
  search: 'search',
  blog: 'article',
  article: 'article',
  gift_card: 'tag',
  404: 'alert',
  password: 'lock',
  'customers/login': 'user',
  'customers/register': 'user',
  'customers/account': 'user',
  'customers/activate_account': 'user',
  'customers/addresses': 'user',
  'customers/order': 'user',
  'customers/reset_password': 'user',
}
const MIN_K = 0.02
const MAX_K = 3
const LOAD_SLOTS = 2
const LAYOUT = 2 // raise when frames move, so a saved view of the old layout is not reused

import { findComponents, openComponent, settled } from './components.js'
import { createEditor } from './editor.js'
import { icon, paintIcons } from './icons.js'
import { $, button, fill, h, openDialog, ownsKeys, ready, wireTooltips } from './ui.js'

paintIcons()

const IN_CONTROL = 'button, a, input, [data-slot^="select"], ui-select-content'
const viewport = $('#viewport')
const world = $('#world')
const panel = $('#panel')
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

let data = null
let storeKey = 'themeboard:v1'
// components: keys of the drawers and pop-ups shown on the canvas. found: every one seen so far.
let state = { devices: ['desktop'], panel: innerWidth > 960, view: null, picks: {}, components: [], found: [] }
let pageFrames = []
let view = { x: 0, y: 0, k: 1 }
const instances = new Map()
const titles = new Map()
let selected = null
let anim = 0
let editor = null

// ---------- helpers ----------
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const keyOf = (frame, device) => `${frame.id}::${device}`
const metaFor = (frame, device) => `${DEVICES[device].label} ${frame.path}`

/** requestAnimationFrame that still fires when the tab is hidden. */
function raf(fn) {
  let done = false
  const run = () => {
    if (!done) {
      done = true
      fn()
    }
  }
  requestAnimationFrame(run)
  setTimeout(run, 120)
}

function debounce(fn, ms) {
  let t
  return (...a) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...a), ms)
  }
}

const save = debounce(() => {
  try {
    localStorage.setItem(storeKey, JSON.stringify({ ...state, view, layout: LAYOUT }))
  } catch {}
}, 250)

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey) || 'null')
    if (!saved) return
    if (Array.isArray(saved.devices)) {
      const ok = saved.devices.filter((d) => DEVICES[d])
      if (ok.length) state.devices = ok
    }
    if (typeof saved.panel === 'boolean') state.panel = saved.panel
    if (saved.picks && typeof saved.picks === 'object') state.picks = saved.picks
    if (Array.isArray(saved.components)) state.components = saved.components.filter((k) => typeof k === 'string')
    if (Array.isArray(saved.found)) state.found = saved.found.filter((c) => c && typeof c.key === 'string' && typeof c.label === 'string' && typeof c.path === 'string')
    if (saved.layout === LAYOUT && saved.view && [saved.view.x, saved.view.y, saved.view.k].every(Number.isFinite)) state.view = saved.view
  } catch {}
}

// ---------- view ----------
function setView(v) {
  view = { x: v.x, y: v.y, k: clamp(v.k, MIN_K, MAX_K) }
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`
  world.style.setProperty('--k', view.k)
  // Labels keep their on-screen size down to 10% zoom, then shrink with the canvas
  // so they never grow larger than the gaps reserved for them.
  world.style.setProperty('--ik', Math.min(1 / view.k, LABEL_CAP))
  $('#zoomLabel').textContent = `${Math.round(view.k * 100)}%`
  let dot = 22 * view.k
  while (dot < 16) dot *= 2
  while (dot > 40) dot /= 2
  viewport.style.backgroundSize = `${dot}px ${dot}px`
  viewport.style.backgroundPosition = `${view.x}px ${view.y}px`
  save()
  scheduleVisibility()
}

function zoomAt(cx, cy, factor) {
  const k = clamp(view.k * factor, MIN_K, MAX_K)
  const r = k / view.k
  setView({ x: cx - (cx - view.x) * r, y: cy - (cy - view.y) * r, k })
}

function zoomCentre(factor) {
  zoomAt(innerWidth / 2, innerHeight / 2, factor)
}

function boundsOf(list) {
  if (!list.length) return null
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
  for (const i of list) {
    x1 = Math.min(x1, i.x)
    y1 = Math.min(y1, i.y)
    x2 = Math.max(x2, i.x + i.w)
    y2 = Math.max(y2, i.y + i.h)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

function fitView(b, maxK = 1) {
  // Room taken by the docked tiles, plus the group name and frame header above the first row.
  const size = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name))
  const narrow = innerWidth <= 960
  const pad = narrow ? 16 : 28
  const left = pad + (state.panel && !narrow ? size('--tb-panel-w') : 0)
  const right = pad + (editor && editor.inspectorOpen && !narrow ? size('--tb-insp-w') : 0)
  const top = size('--tb-bar-h') + 88
  const bottom = size('--tb-tools-h') + pad
  const availW = Math.max(100, innerWidth - left - right)
  const availH = Math.max(100, innerHeight - top - bottom)
  const k = clamp(Math.min(availW / b.w, availH / b.h), MIN_K, maxK)
  return { k, x: left + (availW - b.w * k) / 2 - b.x * k, y: top - b.y * k }
}

function animateTo(target, ms = 340) {
  cancelAnimationFrame(anim)
  if (reduceMotion || document.hidden) return setView(target)
  const from = { ...view }
  const t0 = performance.now()
  const step = (now) => {
    const p = Math.min(1, (now - t0) / ms)
    const e = 1 - Math.pow(1 - p, 3)
    setView({
      x: from.x + (target.x - from.x) * e,
      y: from.y + (target.y - from.y) * e,
      k: from.k * Math.pow(target.k / from.k, e),
    })
    if (p < 1) anim = requestAnimationFrame(step)
  }
  anim = requestAnimationFrame(step)
}

const activeInstances = () => [...instances.values()]
function fitAll() {
  const b = boundsOf(activeInstances())
  if (b) animateTo(fitView(b))
}
function fitInstances(list) {
  const b = boundsOf(list)
  if (b) animateTo(fitView(b, 1.2))
}

// ---------- instances and layout ----------
function createInstance(frame, device) {
  const el = document.createElement('section')
  el.className = 'frame is-waiting'
  el.dataset.group = frame.group
  el.setAttribute('aria-label', `${frame.label}, ${DEVICES[device].label}`)
  el.innerHTML = `
    <header class="frame__bar">
      <span class="frame__name"></span>
      <span class="frame__meta"></span>
      <span class="frame__pickslot"></span>
      <span class="frame__actions">
        <a class="mini" target="_blank" rel="noopener" data-act="open" data-tip="Open in a new tab"></a>
      </span>
    </header>
    <div class="frame__screen">
      <iframe tabindex="-1"></iframe>
      <div class="frame__shield"></div>
      <div class="frame__skeleton"></div>
      <div class="frame__error"></div>
    </div>`
  const inst = {
    key: keyOf(frame, device),
    frame,
    device,
    el,
    iframe: el.querySelector('iframe'),
    state: 'idle',
    slot: false,
    fullH: null,
    x: 0,
    y: 0,
    w: DEVICES[device].w,
    h: DEVICES[device].h,
    restoreScroll: null,
  }
  el._inst = inst
  el.querySelector('.frame__name').textContent = frame.label
  el.querySelector('.frame__meta').textContent = metaFor(frame, device)
  el.querySelector('.frame__screen iframe').title = `${frame.label} (${DEVICES[device].label})`
  el.querySelector('[data-act="open"]').href = new URL(frame.path, data.target).href
  // Read by src/emulate.js inside the page.
  Object.assign(inst.iframe.dataset, { tcW: DEVICES[device].w, tcH: DEVICES[device].h, tcDevice: device })
  const open = el.querySelector('[data-act="open"]')
  open.append(icon('external', 14), h('span', { class: 'sr-only' }, `Open ${frame.label} in a new tab`))
  el.querySelector('.frame__actions').prepend(button(h('span', { class: 'sr-only' }, `Reload ${frame.label}`), () => reloadInstance(inst), { cls: 'mini', icon: 'reload', attrs: { 'data-tip': 'Reload this frame' } }))
  fillPicker(inst)
  inst.iframe.addEventListener('load', () => onFrameLoad(inst))
  world.appendChild(el)
  return inst
}

// Product and article frames can be pointed at any product or article in the store.
function fillPicker(inst) {
  const { frame } = inst
  if (!frame.choices || frame.choices.length < 2) return
  const select = h(
    'ui-select',
    { class: 'frame__pick', 'default-value': frame.path },
    h('ui-select-label', { class: 'sr-only' }, `Page shown in ${frame.label}, ${DEVICES[inst.device].label}`),
    h('ui-select-trigger', {}, h('button', { class: 'frame__pickbtn' }, h('ui-select-value'))),
    h(
      'ui-select-content',
      { class: 'frame__picklist' },
      h('ui-select-input', {}, h('input', { 'aria-label': `Search ${frame.noun || 'pages'}`, placeholder: 'Search' })),
      h('ui-select-empty', {}, 'Nothing matches.'),
      h(
        'ui-select-list',
        {},
        frame.choices.map((c) => h('ui-select-item', { value: c.path, label: c.label }, h('ui-select-item-text', {}, c.label), h('ui-select-item-indicator'))),
      ),
    ),
  )
  select.addEventListener('valuechange', (e) => {
    if (e.detail.value) pickPage(frame, e.detail.value)
  })
  inst.picker = select
  inst.el.querySelector('.frame__pickslot').append(select)
}

function pickPage(frame, pagePath) {
  if (frame.path === pagePath || !frame.choices.some((c) => c.path === pagePath)) return
  frame.path = pagePath
  state.picks[frame.id] = pagePath
  save()
  for (const d of ORDER) {
    const i = instances.get(keyOf(frame, d))
    if (!i) continue
    i.el.querySelector('.frame__meta').textContent = metaFor(frame, d)
    i.el.querySelector('[data-act="open"]').href = new URL(pagePath, data.target).href
    if (i.picker) ready(i.picker).then((p) => p.value !== pagePath && (p.value = pagePath))
    i.el.classList.remove('is-bad', 'has-error')
    i.retries = 0
    i.restoreScroll = null
    i.reloading = false
    if (i.state === 'loading') {
      i.iframe.src = pagePath
      continue
    }
    if (i.state === 'loaded' || i.state === 'error') {
      i.state = 'queued'
      queue.push(i)
    }
  }
  const row = panel.querySelector(`[data-frame="${CSS.escape(frame.id)}"] .path`)
  if (row) row.textContent = row.title = pagePath
  pump()
}

function syncInstances() {
  const wanted = new Set()
  for (const frame of data.frames) {
    for (const d of ORDER) {
      if (!state.devices.includes(d)) continue
      const key = keyOf(frame, d)
      wanted.add(key)
      if (!instances.has(key)) instances.set(key, createInstance(frame, d))
    }
  }
  for (const [key, inst] of instances) {
    if (wanted.has(key)) continue
    if (selected === inst) deselect()
    if (inst.slot) releaseSlot(inst)
    inst.el.remove()
    instances.delete(key)
  }
  queue = queue.filter((i) => instances.has(i.key))
}

function titleFor(group) {
  let el = titles.get(group)
  if (!el) {
    el = document.createElement('h2')
    el.className = 'group-title'
    el.textContent = group
    world.appendChild(el)
    titles.set(group, el)
  }
  return el
}

function layout() {
  const devs = ORDER.filter((d) => state.devices.includes(d))
  const groups = [...new Set(data.frames.map((f) => f.group))]
  for (const el of titles.values()) el.hidden = true
  const pageW = devs.reduce((sum, d) => sum + DEVICES[d].w + GAP, -GAP)
  const maxRow = MAX_ROW * Math.max(1, pageW / DEVICES.desktop.w)
  // Groups fill a shelf from left to right, and a new shelf starts when one is full.
  let shelfX = 0
  let shelfY = 0
  let shelfH = 0
  for (const group of groups) {
    const clusters = data.frames
      .filter((f) => f.group === group)
      .map((frame) => devs.map((d) => instances.get(keyOf(frame, d))).filter(Boolean))
      .filter((list) => list.length)
    if (!clusters.length) continue
    for (const list of clusters) {
      list.forEach((i, n) => {
        i.w = DEVICES[i.device].w
        // Frames are as tall as the page, never shorter than one screen.
        i.h = Math.max(i.fullH || 0, DEVICES[i.device].h)
        // The first screen carries the page name, the ones beside it only say which screen they are.
        i.el.querySelector('.frame__name').textContent = n ? DEVICES[i.device].label : i.frame.label
      })
    }
    const widthOf = (list) => list.reduce((sum, i) => sum + i.w, 0) + GAP * (list.length - 1)
    const groupW = clusters.reduce((sum, list) => sum + widthOf(list), 0) + CLUSTER_GAP * (clusters.length - 1)
    if (shelfX > 0 && shelfX + groupW > maxRow) {
      shelfY += shelfH + HEAD_GAP
      shelfX = 0
      shelfH = 0
    }
    const title = titleFor(group)
    title.hidden = false
    title.style.left = `${shelfX}px`
    title.style.top = `${shelfY}px`
    let x = shelfX
    let y = shelfY
    let rowH = 0
    let right = shelfX
    for (const list of clusters) {
      const cw = widthOf(list)
      if (x > shelfX && x + cw > maxRow) {
        y += rowH + ROW_GAP
        x = shelfX
        rowH = 0
      }
      for (const i of list) {
        i.x = x
        i.y = y
        x += i.w + GAP
        rowH = Math.max(rowH, i.h)
      }
      right = Math.max(right, x - GAP)
      x += CLUSTER_GAP - GAP
    }
    shelfH = Math.max(shelfH, y + rowH - shelfY)
    shelfX = right + GROUP_GAP
  }
  for (const i of instances.values()) {
    const s = i.el.style
    s.left = `${i.x}px`
    s.top = `${i.y}px`
    s.width = `${i.w}px`
    s.height = `${i.h}px`
    s.setProperty('--fw', i.w)
  }
}

// ---------- loading ----------
let queue = []
let visibilityPending = false

function scheduleVisibility() {
  if (visibilityPending) return
  visibilityPending = true
  raf(() => {
    visibilityPending = false
    checkVisibility()
  })
}

function checkVisibility() {
  if (!data) return
  const m = 900
  for (const i of instances.values()) {
    if (i.state !== 'idle') continue
    const sx = i.x * view.k + view.x
    const sy = i.y * view.k + view.y
    if (sx < innerWidth + m && sx + i.w * view.k > -m && sy < innerHeight + m && sy + i.h * view.k > -m) {
      i.state = 'queued'
      queue.push(i)
    }
  }
  pump()
}

function pump() {
  const cx = innerWidth / 2
  const cy = innerHeight / 2
  const dist = (i) => Math.hypot((i.x + i.w / 2) * view.k + view.x - cx, (i.y + i.h / 2) * view.k + view.y - cy)
  queue.sort((a, b) => dist(a) - dist(b))
  while (LOAD_SLOTS > slots() && queue.length) loadInstance(queue.shift())
}

const slots = () => [...instances.values()].filter((i) => i.slot).length

function loadInstance(i) {
  i.state = 'loading'
  i.slot = true
  i.timer = setTimeout(() => failInstance(i, 'This page took too long to load.'), 40000)
  if (i.reloading) {
    i.reloading = false
    try {
      i.restoreScroll = i.iframe.contentWindow.scrollY
      i.iframe.contentWindow.location.reload()
      return
    } catch {}
  }
  i.iframe.src = i.frame.path
}

function releaseSlot(i) {
  clearTimeout(i.timer)
  i.slot = false
  pump()
}

function failInstance(i, message) {
  i.state = 'error'
  i.el.classList.add('has-error')
  i.el.querySelector('.frame__error').textContent = message
  if (i.slot) releaseSlot(i)
}

function onFrameLoad(i) {
  if (!i.iframe.getAttribute('src')) return
  let win, doc
  try {
    win = i.iframe.contentWindow
    doc = win.document
  } catch {
    return failInstance(i, 'This page could not be read.')
  }
  const text = doc.body ? doc.body.textContent || '' : ''
  if (text.startsWith('themeboard could not reach')) return failInstance(i, 'The dev server is not reachable.')

  const meta = doc.querySelector('meta[name="themeboard-status"]')
  const status = meta ? Number(meta.content) : 200
  if (status >= 500 && (i.retries || 0) < 2) {
    // The dev server sometimes drops a render under load. Try again shortly.
    i.retries = (i.retries || 0) + 1
    setTimeout(() => {
      i.iframe.src = i.frame.path
    }, 1500 * i.retries)
    return
  }
  i.state = 'loaded'
  i.el.classList.remove('is-waiting', 'has-error')
  i.el.classList.add('is-loaded')
  if (i.slot) releaseSlot(i)
  const bad = status >= 400 && i.frame.template !== '404'
  i.el.classList.toggle('is-bad', bad)
  const base = metaFor(i.frame, i.device)
  i.el.querySelector('.frame__meta').textContent = bad ? `Error ${status}, ${base}` : base

  win.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const r = i.iframe.getBoundingClientRect()
      zoomAt(r.left + e.clientX * view.k, r.top + e.clientY * view.k, Math.exp(-e.deltaY * 0.01))
    },
    { passive: false },
  )
  win.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') deselect()
  })
  if (i.restoreScroll != null) {
    win.scrollTo(0, i.restoreScroll)
    i.restoreScroll = null
  }
  i.measures = 0
  if (i.ro) i.ro.disconnect()
  i.ro = new ResizeObserver(debounce(() => measure(i), 150))
  i.ro.observe(doc.documentElement)
  if (doc.body) i.ro.observe(doc.body)
  if (i.frame.component) showComponent(i, win)
  else {
    scheduleMeasure(i)
    scanComponents(i, win)
  }
  document.dispatchEvent(new CustomEvent('tc:frameload', { detail: i }))
}

// Reloads share the load queue, so a full reload never hits the dev server with
// every page at once. Frames on screen go first.
function reloadInstance(i) {
  if (i.state !== 'loaded') return
  i.state = 'queued'
  i.reloading = true
  queue.push(i)
  pump()
}

const reloadAll = () => instances.forEach(reloadInstance)

// ---------- page height ----------
// Each frame is as tall as its page. Measure after load, again once images and
// fonts settle, and whenever the page resizes (lazy images, accordions).
function scheduleMeasure(i) {
  setTimeout(() => measure(i), 600)
  setTimeout(() => measure(i), 2500)
}

function measure(i) {
  // A component frame is one screen: the drawer, over the top of its page.
  if (i.state !== 'loaded' || i.frame.component) return
  try {
    const win = i.iframe.contentWindow
    const doc = win.document
    const html = doc.documentElement.getBoundingClientRect().height
    const body = doc.body ? doc.body.getBoundingClientRect().bottom + win.scrollY : 0
    const h = Math.min(MAX_FULL, Math.ceil(Math.max(html, body)))
    if (h > 100 && Math.abs(h - (i.fullH || 0)) > 2) {
      // A page that sizes itself in vh would chase its own frame height. Stop after a few passes.
      if (++i.measures > 12) {
        if (i.ro) i.ro.disconnect()
        return
      }
      i.fullH = h
      layout()
    }
  } catch {}
}

// ---------- components ----------
// Drawers and pop-ups are found in the pages as they load. Each one the user
// checks gets a frame one screen tall that loads its page and opens it.
const componentFrame = (c) => ({
  id: `component:${c.key}`,
  template: 'component',
  label: c.label,
  group: 'Components',
  path: c.path,
  component: c,
})

function knownComponents() {
  const list = [...(data.components || [])]
  for (const c of state.found) if (!list.some((x) => x.key === c.key)) list.push(c)
  return list
}

function rebuildFrames() {
  const known = knownComponents()
  const shown = state.components.map((k) => known.find((c) => c.key === k)).filter(Boolean)
  data.frames = [...pageFrames, ...shown.map(componentFrame)]
  syncInstances()
  layout()
  scheduleVisibility()
}

function setComponents(keys) {
  const added = keys.filter((k) => !state.components.includes(k))
  state.components = keys
  save()
  rebuildFrames()
  const fresh = [...instances.values()].filter((i) => i.frame.component && added.includes(i.frame.component.key))
  if (fresh.length) fitInstances(fresh)
}

async function scanComponents(i, win) {
  await settled(win)
  if (i.state !== 'loaded') return
  let found
  try {
    found = findComponents(win.document)
  } catch {
    return
  }
  let changed = false
  for (const c of found) {
    const had = state.found.find((x) => x.key === c.key)
    // The home page is the best place to open a header drawer from.
    if (!had) state.found.push({ key: c.key, label: c.label, path: i.frame.path })
    else if (i.frame.template === 'index' && had.path !== i.frame.path) had.path = i.frame.path
    else continue
    changed = true
  }
  if (changed) {
    save()
    renderComponents()
  }
}

async function showComponent(i, win) {
  const name = i.frame.label
  const screen = DEVICES[i.device].label.toLowerCase()
  await settled(win)
  if (i.state !== 'loaded') return
  let result
  try {
    result = await openComponent(win, i.frame.component)
  } catch {
    result = 'hidden'
  }
  if (i.state !== 'loaded') return
  // A note, not a failure: the frame still reloads when the theme changes.
  const note = (text) => {
    i.el.classList.add('has-error')
    i.el.querySelector('.frame__error').textContent = text
  }
  if (result === 'missing') note(`${name} is not on ${i.frame.path} any more.`)
  else if (result === 'hidden') note(`${name} does not open on ${screen}. The theme may only show it at other widths.`)
}

const componentsSection = h('section', { class: 'panel__components', 'aria-labelledby': 'componentsTitle' })

function renderComponents() {
  if (!data) return
  const known = knownComponents()
  const title = h('h3', { id: 'componentsTitle' }, 'Components')
  if (!known.length) {
    fill(componentsSection, title, h('p', { class: 'panel__note' }, 'Looking for drawers and pop-ups as pages load.'))
    return
  }
  const checked = state.components.filter((k) => known.some((c) => c.key === k))
  const group = h(
    'ui-checkbox-group',
    { 'aria-labelledby': 'componentsTitle', 'default-value': checked.join(','), class: 'panel__checks' },
    known.map((c) =>
      h(
        'label',
        { class: 'panel__check', title: `Opens on ${c.path}` },
        h('ui-checkbox', { value: c.key }, h('ui-checkbox-indicator', { 'aria-hidden': 'true' })),
        h('span', {}, c.label),
      ),
    ),
  )
  group.addEventListener('valuechange', (e) => setComponents(e.detail.value))
  fill(componentsSection, title, h('p', { class: 'panel__note' }, 'Check one to see it open on the canvas.'), group)
}

// ---------- selection ----------
function select(i) {
  if (selected === i) return
  if (selected) selected.el.classList.remove('is-active')
  selected = i
  i.el.classList.add('is-active')
  markCurrent(i.frame.id)
}

function deselect() {
  if (!selected) return
  selected.el.classList.remove('is-active')
  selected = null
  markCurrent(null)
  viewport.focus({ preventScroll: true })
}

// ---------- pointer ----------
let drag = null
viewport.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.button !== 1) return
  if (e.target.closest(IN_CONTROL)) return
  const shield = e.target.closest('.frame__shield')
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    vx: view.x,
    vy: view.y,
    moved: false,
    inst: shield ? shield.closest('.frame')._inst : null,
  }
  viewport.setPointerCapture(e.pointerId)
  if (e.button === 1) e.preventDefault()
})
viewport.addEventListener('pointermove', (e) => {
  if (!drag) {
    if (editor && editor.on) {
      const shield = e.target.closest && e.target.closest('.frame__shield')
      if (shield) editor.hover(shield.closest('.frame')._inst, e)
      else editor.leave()
    }
    return
  }
  if (e.pointerId !== drag.id) return
  const dx = e.clientX - drag.x
  const dy = e.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  if (!drag.moved) {
    drag.moved = true
    viewport.classList.add('is-panning')
    cancelAnimationFrame(anim)
  }
  setView({ x: drag.vx + dx, y: drag.vy + dy, k: view.k })
})
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return
  const wasClick = !drag.moved && e.type === 'pointerup'
  if (wasClick) {
    if (drag.inst && editor && editor.on) editor.pick(drag.inst, e)
    else if (drag.inst) select(drag.inst)
    else deselect()
  }
  viewport.classList.remove('is-panning')
  drag = null
}
viewport.addEventListener('pointerleave', () => editor && editor.leave())
viewport.addEventListener('pointerup', endDrag)
viewport.addEventListener('pointercancel', endDrag)

viewport.addEventListener(
  'wheel',
  (e) => {
    if (e.target.closest && e.target.closest('ui-select-content')) return
    e.preventDefault()
    cancelAnimationFrame(anim)
    if (e.ctrlKey || e.metaKey) {
      zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01))
    } else {
      const scale = e.deltaMode === 1 ? 16 : 1
      setView({ x: view.x - e.deltaX * scale, y: view.y - e.deltaY * scale, k: view.k })
    }
  },
  { passive: false },
)


// ---------- toolbar ----------
const devicesGroup = $('#devices')
const panelToggle = $('#panelToggle')

async function paintToolbar() {
  panel.hidden = !state.panel
  const [group, toggle] = await Promise.all([ready(devicesGroup), ready(panelToggle)])
  const want = ORDER.filter((d) => state.devices.includes(d))
  if (String(group.value) !== String(want)) group.value = want
  if (toggle.pressed !== state.panel) toggle.pressed = state.panel
}

function setDevices(list) {
  state.devices = ORDER.filter((d) => list.includes(d))
  syncInstances()
  layout()
  paintToolbar()
  save()
  fitAll()
  scheduleVisibility()
}

function toggleDevice(d) {
  const has = state.devices.includes(d)
  if (has && state.devices.length === 1) return
  setDevices(has ? state.devices.filter((x) => x !== d) : [...state.devices, d])
}

function togglePanel(open = !state.panel) {
  state.panel = open
  paintToolbar()
  save()
}

devicesGroup.addEventListener('valuechange', (e) => {
  // At least one breakpoint stays on.
  if (!e.detail.value.length) return e.preventDefault()
  setDevices(e.detail.value)
})
panelToggle.addEventListener('pressedchange', (e) => togglePanel(e.detail.value))
const onPress = (id, fn) => $(`#${id} button`).addEventListener('click', fn)
onPress('zoomIn', () => zoomCentre(1.25))
onPress('zoomOut', () => zoomCentre(0.8))
onPress('fit', fitAll)
onPress('actual', () => zoomCentre(1 / view.k))
onPress('reload', reloadAll)
onPress('helpBtn', () => openDialog('help'))
wireTooltips(document)

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return
  if (ownsKeys(e.target)) return
  const step = 80
  if (e.shiftKey && e.code === 'Digit1') return fitAll()
  if (e.shiftKey && e.code === 'Digit2') return selected && fitInstances([selected])
  if (e.shiftKey && e.code === 'Digit0') return zoomCentre(1 / view.k)
  switch (e.key) {
    case 'Escape':
      return deselect()
    case 'f':
      return fitAll()
    case '1':
      return toggleDevice('desktop')
    case '2':
      return toggleDevice('tablet')
    case '3':
      return toggleDevice('mobile')
    case 'r':
      return reloadAll()
    case 'p':
      return togglePanel()
    case '+':
    case '=':
      return zoomCentre(1.25)
    case '-':
      return zoomCentre(0.8)
    case '?':
      return openDialog('help')
    case 'ArrowLeft':
      return setView({ ...view, x: view.x + step })
    case 'ArrowRight':
      return setView({ ...view, x: view.x - step })
    case 'ArrowUp':
      return setView({ ...view, y: view.y + step })
    case 'ArrowDown':
      return setView({ ...view, y: view.y - step })
  }
})

// ---------- panel ----------
function renderPanel() {
  panel.textContent = ''
  const count = pageFrames.length
  panel.append(
    h('div', { class: 'panel__head' }, h('h2', {}, data.theme), h('p', { title: `Dev server at ${data.target}` }, `${count} page${count === 1 ? '' : 's'} from ${new URL(data.target).host}`)),
  )
  const groups = [...new Set(pageFrames.map((f) => f.group))]
  for (const group of groups) {
    panel.appendChild(h('h3', {}, group))
    for (const frame of pageFrames.filter((f) => f.group === group)) {
      const b = button(
        [icon(PAGE_ICONS[frame.template.split('.')[0]] || 'page', 18), h('span', { class: 'panel__label' }, frame.label), h('span', { class: 'path', title: frame.path }, frame.path)],
        () => {
          // On a small screen the list covers the canvas, so step out of the way.
          if (innerWidth <= 960) togglePanel(false)
          fitInstances(ORDER.map((d) => instances.get(keyOf(frame, d))).filter(Boolean))
          markCurrent(frame.id)
        },
        { cls: 'panel__item', attrs: { 'data-frame': frame.id, 'data-group': group } },
      )
      panel.appendChild(b)
    }
  }
  panel.appendChild(componentsSection)
  renderComponents()
  if (data.skipped.length) {
    panel.appendChild(h('h3', {}, 'Not shown'))
    for (const s of data.skipped) {
      const d = document.createElement('span')
      d.className = 'skipped'
      d.textContent = s.template
      const small = document.createElement('small')
      small.textContent = s.reason
      d.appendChild(small)
      panel.appendChild(d)
    }
  }
}

function markCurrent(id) {
  panel.querySelectorAll('button[data-frame]').forEach((b) => b.toggleAttribute('data-current', b.dataset.frame === id))
}

// ---------- hot reload ----------
function connectHotReload() {
  const live = $('#live')
  const set = (state, text) => {
    live.dataset.state = state
    live.textContent = text
  }
  const es = new EventSource('/')
  let opened = false
  const reloadSoon = debounce(reloadAll, 350)
  es.onopen = () => set('live', 'Live')
  es.onerror = () => set('offline', 'Offline')
  es.onmessage = (e) => {
    let ev
    try {
      ev = JSON.parse(e.data)
    } catch {
      return
    }
    if (ev.type === 'open') {
      if (opened) reloadSoon()
      opened = true
      return
    }
    const key = String(ev.key || '')
    if (/^assets\/.+\.css(\.liquid)?$/.test(key) && ev.type === 'update') {
      refreshCss(key.split('/').pop().replace(/\.liquid$/, ''))
    } else if (/^templates\/.+\.json$/.test(key)) {
      // Only frames that render this template need to reload.
      pendingTemplates.add(key.slice('templates/'.length, -'.json'.length))
      reloadTemplatesSoon()
    } else {
      reloadSoon()
    }
  }
}

let pendingTemplates = new Set()
const reloadTemplatesSoon = debounce(() => {
  const names = pendingTemplates
  pendingTemplates = new Set()
  for (const i of instances.values()) if (names.has(i.frame.template)) reloadInstance(i)
}, 350)

function refreshCss(file) {
  const stamp = Date.now()
  for (const i of instances.values()) {
    if (i.state !== 'loaded') continue
    let doc
    try {
      doc = i.iframe.contentDocument
    } catch {
      continue
    }
    doc.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      const url = new URL(link.href, doc.baseURI)
      if (!url.pathname.endsWith(`/${file}`)) return
      url.searchParams.set('_tc', stamp)
      const next = link.cloneNode()
      next.href = url.href
      next.addEventListener('load', () => link.remove())
      link.after(next)
    })
  }
}

// ---------- boot ----------
async function boot() {
  restore()
  paintToolbar()
  let res
  try {
    res = await fetch('/__canvas/api/frames', { cache: 'no-store' })
    data = await res.json()
  } catch (err) {
    return showEmpty('Could not reach themeboard', String(err.message || err))
  }
  if (data.error) return showEmpty('Could not build the canvas', data.error)
  if (!data.frames.length) return showEmpty('No pages to show', 'This theme has no templates themeboard knows how to open.')

  storeKey = `themeboard:v1:${data.theme}`
  state.components = []
  state.found = []
  restore()
  paintToolbar()
  document.title = `${data.theme} · Themeboard`

  for (const f of data.frames) {
    const want = state.picks[f.id]
    if (want && f.choices && f.choices.some((c) => c.path === want)) f.path = want
  }
  if (data.edit) editor = createEditor({ view: () => view, onLayoutChange: () => {} })
  pageFrames = data.frames
  rebuildFrames()
  renderPanel()
  setView(state.view || { x: 0, y: 0, k: 1 })
  if (!state.view) {
    // A phone has no room for every page at a readable size, so it opens on the first one.
    const b = boundsOf(innerWidth <= 560 ? activeInstances().slice(0, 1) : activeInstances())
    if (b) setView(fitView(b))
  }
  connectHotReload()
  scheduleVisibility()
  addEventListener('resize', scheduleVisibility)
}

function showEmpty(title, body) {
  const el = $('#empty')
  el.hidden = false
  el.textContent = ''
  const s = document.createElement('div')
  const strong = document.createElement('strong')
  strong.textContent = title
  s.append(strong, document.createTextNode(body))
  el.appendChild(s)
}

boot()
