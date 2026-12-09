// Drawers, modals and pop-ups a theme opens from a button: cart drawer, search,
// menu drawer, quick add. They are found in a loaded page, then shown in a frame
// of their own by loading that page and pressing the same button.

const CONTAINERS = 'dialog, [role="dialog"], [aria-modal="true"], [popover]'
const OVERLAY_WORD = /drawer|modal|popup|popover|dialog/i
const STEM_ATTR = /^data-(.+?)-(open|opener|toggle|show|trigger)$/

// Section ids ("template--28609565393066__main") differ between templates, so a
// name that keeps one would list the same drawer once per page.
const kebab = (s) =>
  String(s)
    .replace(/(template|sections)--\d+__[\w-]*/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()

const FILLER = new Set(['details', 'container', 'wrapper', 'component', 'section', 'shopify', 'theme', 'el'])

export const labelOf = (name) => {
  const all = kebab(name).split('-').filter(Boolean)
  let words = all.filter((w) => !FILLER.has(w)).length ? all.filter((w) => !FILLER.has(w)) : all
  // Ids often end in a section id ("pickup-drawer-template--123__main"). Stop at the overlay word.
  const last = words.findLastIndex((w) => OVERLAY_WORD.test(w))
  if (last !== -1) words = words.slice(0, last + 1)
  if (!words.length) return 'Pop-up'
  return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

/** Names that describe an overlay: ids, custom element tags, data attributes and the BEM block of its class. */
// Ids come first: Horizon wraps every drawer in <theme-drawer id="cart-drawer">,
// so the tag and class name say nothing about which drawer it is.
function namesOf(el) {
  const up = []
  for (let n = el, depth = 0; n && n.localName !== 'body' && depth < 3; n = n.parentElement, depth++) up.push(n)
  const names = [
    ...up.map((n) => n.id),
    ...up.map((n) => (n.localName.includes('-') ? n.localName : '')),
    ...[...el.attributes].filter((a) => a.name.startsWith('data-') && a.name.length > 5).map((a) => a.name.slice(5)),
    (el.classList[0] || '').split('__')[0],
  ]
  return [...new Set(names.map(kebab).filter(Boolean))]
}

/** Elements with data-search-open, data-cart-drawer-toggle and the like, with their stem. */
function stemTriggers(doc) {
  const out = []
  for (const t of doc.body.querySelectorAll('*')) {
    for (const a of t.attributes) {
      const m = STEM_ATTR.exec(a.name)
      if (m) out.push({ el: t, stem: m[1] })
    }
  }
  return out
}

function visible(el) {
  const win = el.ownerDocument.defaultView
  const cs = win.getComputedStyle(el)
  if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
  const r = el.getBoundingClientRect()
  return r.width > 2 && r.height > 2
}

export function isOpen(el) {
  if ((el.localName === 'dialog' || el.localName === 'details') && !el.open) return false
  if (el.localName === 'details') return [...el.children].some((c) => c.localName !== 'summary' && visible(c))
  if (el.hasAttribute('popover')) {
    try {
      if (!el.matches(':popover-open')) return false
    } catch {}
  }
  return visible(el)
}

/** Buttons and links that open `el`, best first. Elements inside the overlay itself are close buttons. */
function triggersFor(doc, el, names, stems) {
  const found = []
  const summary = el.localName === 'details' ? el.querySelector(':scope > summary') : null
  const add = (list) => {
    for (const t of list) if ((t === summary || !el.contains(t)) && !found.includes(t)) found.push(t)
  }
  const ids = []
  for (let n = el, depth = 0; n && n.localName !== 'body' && depth < 3; n = n.parentElement, depth++) if (n.id) ids.push(n.id)
  for (const id of ids) {
    const q = CSS.escape(id)
    add(doc.querySelectorAll(`[aria-controls="${q}"], [popovertarget="${q}"], [commandfor="${q}"], [href="#${q}"], [data-target="#${q}"], [data-bs-target="#${q}"]`))
    // Horizon and its relatives wire buttons with on:click="#id/method".
    add([...doc.querySelectorAll('button, a, summary, [role="button"]')].filter((b) => (b.getAttribute('on:click') || '').startsWith(`#${id}/`)))
  }
  if (summary) add([summary])
  // data-search-open, data-cart-drawer-toggle: a stem that starts one of the overlay's names.
  add(stems.filter(({ stem }) => names.some((n) => n === stem || n.startsWith(`${stem}-`))).map((s) => s.el))
  // Shopify's own links, which themes intercept to open a drawer instead.
  const has = (word) => names.some((n) => n.split('-').includes(word))
  if (has('cart')) add(doc.querySelectorAll('header a[href$="/cart"], a[href="/cart"]'))
  if (has('search')) add(doc.querySelectorAll('header a[href$="/search"], a[href="/search"], button[aria-label*="search" i]'))
  if (has('menu')) add(doc.querySelectorAll('header button[aria-label*="menu" i], header summary[aria-label*="menu" i]'))
  return found.sort((a, b) => visible(b) - visible(a))
}

/** Every overlay in the page that something opens, as { key, label, el, trigger }. */
export function findComponents(doc) {
  if (!doc || !doc.body) return []
  const containers = [...doc.querySelectorAll(CONTAINERS)]
  for (const d of doc.querySelectorAll('details')) {
    const host = `${d.id} ${d.className} ${d.parentElement ? d.parentElement.localName : ''}`
    if (OVERLAY_WORD.test(host)) containers.push(d)
  }
  const out = []
  const keys = new Set()
  const stems = stemTriggers(doc)
  for (const el of containers) {
    // A panel inside a drawer belongs to the drawer.
    if (containers.some((other) => other !== el && other.contains(el))) continue
    const names = namesOf(el)
    const trigger = triggersFor(doc, el, names, stems)[0]
    if (!trigger) continue
    const name = names.find((n) => OVERLAY_WORD.test(n) || /cart|search|menu/.test(n)) || names[0] || trigger.getAttribute('aria-label') || 'pop-up'
    const label = labelOf(name)
    let key = kebab(label) || 'pop-up'
    while (keys.has(key)) key += '-2'
    keys.add(key)
    out.push({ key, label, el, trigger })
  }
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (test()) return true
  return test()
}

/** A click that runs the theme's handlers but never follows a link away from the page. */
function press(win, el) {
  const stay = (e) => {
    if (e.target.closest && e.target.closest('a[href]')) e.preventDefault()
  }
  win.addEventListener('click', stay)
  try {
    el.click()
  } finally {
    win.removeEventListener('click', stay)
  }
}

function forceOpen(el) {
  try {
    if (el.localName === 'dialog') el.showModal()
    else if (el.localName === 'details') el.open = true
    else if (el.hasAttribute('popover')) el.showPopover()
    else return false
    return true
  } catch {
    return false
  }
}

/**
 * Open a component in a loaded page. Resolves to 'open', 'hidden' (the theme
 * does not show it at this width) or 'missing' (this page does not have it).
 */
export async function openComponent(win, comp) {
  const doc = win.document
  if (comp.click) {
    const target = doc.querySelector(comp.click)
    if (!target) return 'missing'
    press(win, target)
    await sleep(800)
    return 'open'
  }
  const found = findComponents(doc).find((c) => c.key === comp.key)
  if (!found) return 'missing'
  press(win, found.trigger)
  if (await waitFor(() => isOpen(found.el), 2500)) return 'open'
  // Some themes open from a document listener the click did not reach. Open it directly.
  if (forceOpen(found.el) && (await waitFor(() => isOpen(found.el), 1000))) return 'open'
  return 'hidden'
}

/** Resolves once src/emulate.js has finished its scroll sweep, or after a few seconds. */
export function settled(win) {
  if (win.__themeboardSettled) return Promise.resolve()
  return new Promise((resolve) => {
    win.addEventListener('themeboard:settled', resolve, { once: true })
    setTimeout(resolve, 6000)
  })
}
