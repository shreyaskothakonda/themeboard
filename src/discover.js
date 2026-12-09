import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const TEMPLATE_EXT = /\.(json|liquid)$/
export const GROUPS = ['Home', 'Shop', 'Content', 'Account', 'Utility']
const TYPE_ORDER = ['index', 'list-collections', 'collection', 'product', 'cart', 'search', 'page', 'blog', 'article']

/** Template names in a theme folder, e.g. "index", "page.about", "customers/login". */
export async function listTemplates(themeDir) {
  const root = path.join(themeDir, 'templates')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return null
  }
  const names = new Set()
  for (const e of entries) {
    if (e.isFile() && TEMPLATE_EXT.test(e.name)) names.add(e.name.replace(TEMPLATE_EXT, ''))
    if (e.isDirectory()) {
      const inner = await readdir(path.join(root, e.name)).catch(() => [])
      for (const f of inner) {
        if (TEMPLATE_EXT.test(f)) names.add(`${e.name}/${f.replace(TEMPLATE_EXT, '')}`)
      }
    }
  }
  return [...names].sort()
}

/** "collection.products-listing" -> { type: "collection", suffix: "products-listing" } */
export function parseTemplate(name) {
  if (name.includes('/')) return { type: name, suffix: '' }
  const dot = name.indexOf('.')
  if (dot === -1) return { type: name, suffix: '' }
  return { type: name.slice(0, dot), suffix: name.slice(dot + 1) }
}

const uniq = (list) => [...new Set(list)]

/**
 * Real handles from the storefront sitemap, so frames point at pages that exist.
 * fetchText(path) must return the response body as text and throw on failure.
 */
export async function getHandles(fetchText) {
  const out = { products: [], collections: [], pages: [], blogs: [], articles: [] }
  const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&').trim())
  const add = (loc) => {
    let pathname
    try {
      pathname = new URL(loc).pathname
    } catch {
      return
    }
    const seg = pathname.split('/').filter(Boolean)
    if (seg[0] === 'products' && seg[1]) out.products.push(decodeURIComponent(seg[1]))
    else if (seg[0] === 'collections' && seg[1]) out.collections.push(decodeURIComponent(seg[1]))
    else if (seg[0] === 'pages' && seg[1]) out.pages.push(decodeURIComponent(seg[1]))
    else if (seg[0] === 'blogs' && seg[1] && seg[2]) out.articles.push(`${seg[1]}/${seg[2]}`)
    else if (seg[0] === 'blogs' && seg[1]) out.blogs.push(seg[1])
  }

  try {
    const index = await fetchText('/sitemap.xml')
    const children = locs(index)
      .map((loc) => {
        try {
          const u = new URL(loc)
          return u.pathname + u.search
        } catch {
          return null
        }
      })
      .filter((p) => p && /sitemap_(products|collections|pages|blogs)_1\.xml/.test(p))
    const bodies = await Promise.all(children.map((p) => fetchText(p).catch(() => '')))
    for (const body of bodies) for (const loc of locs(body)) add(loc)
  } catch {
    // Sitemap can be unavailable (password page, new store). Fall back below.
  }

  if (!out.products.length) {
    try {
      const json = JSON.parse(await fetchText('/products.json?limit=10'))
      for (const p of json.products || []) out.products.push(p.handle)
    } catch {}
  }
  if (!out.collections.length) {
    try {
      const json = JSON.parse(await fetchText('/collections.json?limit=10'))
      for (const c of json.collections || []) out.collections.push(c.handle)
    } catch {}
  }

  for (const k of Object.keys(out)) out[k] = uniq(out[k])
  return out
}

const TYPE_LABELS = {
  index: 'Home',
  'list-collections': 'Collection list',
  collection: 'Collection',
  product: 'Product',
  cart: 'Cart',
  search: 'Search',
  page: 'Page',
  blog: 'Blog',
  article: 'Article',
  404: '404',
  'customers/login': 'Login',
  'customers/register': 'Register',
}

const titleCase = (s) =>
  s
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')

const labelFor = (type, suffix) => {
  const base = TYPE_LABELS[type] || titleCase(type)
  return suffix ? `${base}: ${titleCase(suffix)}` : base
}

const withView = (p, suffix) => (suffix ? `${p}${p.includes('?') ? '&' : '?'}view=${encodeURIComponent(suffix)}` : p)

/** Pick the handle that best matches a template suffix, else the first one. */
function pickBySuffix(handles, suffix) {
  if (!suffix) return handles[0]
  const exact = handles.find((h) => h === suffix)
  if (exact) return exact
  const loose = handles.find((h) => h.includes(suffix) || suffix.includes(h))
  return loose || handles[0]
}

const MAX_CHOICES = 300

/** Pages a frame can be switched to, as { path, label }. Labels come from the handle. */
function choicesFor(handles, toPath, suffix) {
  return handles.slice(0, MAX_CHOICES).map((h) => ({
    path: withView(toPath(h), suffix),
    label: h.split('/').map(titleCase).join(' / '),
  }))
}

/**
 * Turn template names plus real handles into the frames shown on the canvas.
 * Returns { frames, skipped } where skipped explains every template left out.
 */
export function buildFrames(templates, handles, config = {}) {
  const frames = []
  const skipped = []
  const exclude = new Set(config.exclude || [])
  const skip = (template, reason) => skipped.push({ template, reason })

  const suffixed = (type) => templates.map(parseTemplate).filter((t) => t.type === type && t.suffix).map((t) => t.suffix)
  const searchTerm = (handles.products[0] || 'shop').split('-')[0]

  for (const name of templates) {
    if (exclude.has(name)) {
      skip(name, 'Hidden in themeboard.json')
      continue
    }
    const { type, suffix } = parseTemplate(name)
    const label = labelFor(type, suffix)
    const make = (group, pagePath, extra = {}) =>
      frames.push({ id: name, template: name, label, group, path: pagePath, ...extra })

    switch (type) {
      case 'index':
        make('Home', '/')
        break
      case 'list-collections':
        make('Shop', withView('/collections', suffix))
        break
      case 'collection': {
        const real = handles.collections.filter((h) => h !== 'all')
        const choices = choicesFor(real, (x) => `/collections/${x}`, suffix)
        if (!suffix) {
          // Every store has /collections/all, so the default template always shows the full catalogue.
          make('Shop', '/collections/all', { noun: 'collections', choices: [{ path: '/collections/all', label: 'All products' }, ...choices] })
          break
        }
        // frontpage is Shopify's built-in home page collection, rarely what a listing template is for.
        const shop = real.filter((x) => x !== 'frontpage')
        const h = pickBySuffix(shop.length ? shop : real, suffix)
        if (!h) skip(name, 'The store has no collections yet')
        else make('Shop', withView(`/collections/${h}`, suffix), { noun: 'collections', choices })
        break
      }
      case 'product': {
        const h = pickBySuffix(handles.products, suffix)
        if (!h) skip(name, 'The store has no products yet')
        else make('Shop', withView(`/products/${h}`, suffix), { noun: 'products', choices: choicesFor(handles.products, (x) => `/products/${x}`, suffix) })
        break
      }
      case 'cart':
        make('Shop', withView('/cart', suffix))
        break
      case 'search':
        make('Shop', withView(`/search?q=${encodeURIComponent(searchTerm)}`, suffix))
        break
      case 'page': {
        if (!handles.pages.length) {
          skip(name, 'The store has no pages yet')
          break
        }
        if (suffix) {
          make('Content', withView(`/pages/${pickBySuffix(handles.pages, suffix)}`, suffix))
        } else {
          const taken = suffixed('page')
          const free = handles.pages.find((h) => !taken.some((s) => h === s || h.includes(s)))
          if (free) make('Content', `/pages/${free}`)
          else skip(name, 'Every page in the store uses a custom template')
        }
        break
      }
      case 'blog': {
        const h = pickBySuffix(handles.blogs, suffix)
        if (!h) skip(name, 'The store has no blogs yet')
        else make('Content', withView(`/blogs/${h}`, suffix))
        break
      }
      case 'article': {
        const h = handles.articles[0]
        if (!h) skip(name, 'The store has no articles yet')
        else make('Content', withView(`/blogs/${h}`, suffix), { noun: 'articles', choices: choicesFor(handles.articles, (x) => `/blogs/${x}`, suffix) })
        break
      }
      case '404':
        make('Utility', '/themeboard-404-probe')
        break
      case 'customers/login':
        make('Account', '/account/login')
        break
      case 'customers/register':
        make('Account', '/account/register')
        break
      case 'password':
        skip(name, 'Only renders while the storefront password is on')
        break
      case 'gift_card':
        skip(name, 'Needs a real gift card to render')
        break
      case 'customers/account':
      case 'customers/addresses':
      case 'customers/order':
        skip(name, 'Needs a signed-in customer')
        break
      case 'customers/reset_password':
      case 'customers/activate_account':
        skip(name, 'Needs a link from a customer email')
        break
      default:
        if (type.startsWith('metaobject/')) skip(name, 'Needs a metaobject entry')
        else if (type.startsWith('robots')) skip(name, 'Not a visual page')
        else skip(name, 'No known URL for this template')
    }
  }

  for (const extra of config.frames || []) {
    if (!extra || !onDevServer(extra.path)) continue
    frames.push({
      id: extra.id || `custom:${extra.path}`,
      template: extra.template || 'custom',
      label: extra.label || extra.path,
      group: GROUPS.includes(extra.group) ? extra.group : 'Content',
      path: extra.path,
    })
  }

  const typeRank = (f) => {
    const i = TYPE_ORDER.indexOf(parseTemplate(f.template).type)
    return i === -1 ? TYPE_ORDER.length : i
  }
  frames.sort(
    (a, b) =>
      GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) ||
      typeRank(a) - typeRank(b) ||
      a.template.split('.').length - b.template.split('.').length ||
      a.template.localeCompare(b.template),
  )
  return { frames, skipped, components: configComponents(config) }
}

// Only paths on the dev server: '//host' or 'https://' would frame another site.
const onDevServer = (p) => typeof p === 'string' && /^\/(?![\/\\])/.test(p)

/**
 * Drawers and pop-ups the viewer cannot find on its own, from themeboard.json:
 * { "label": "Newsletter", "path": "/", "click": "[data-newsletter-open]" }.
 * The viewer opens the page and clicks the first element that matches.
 */
export function configComponents(config = {}) {
  const out = []
  const keys = new Set()
  for (const c of Array.isArray(config.components) ? config.components : []) {
    if (!c || typeof c.label !== 'string' || !c.label.trim() || typeof c.click !== 'string' || !c.click.trim()) continue
    const pagePath = c.path === undefined ? '/' : c.path
    if (!onDevServer(pagePath)) continue
    let key = `custom-${c.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
    while (keys.has(key)) key += '-2'
    keys.add(key)
    out.push({ key, label: c.label.trim(), path: pagePath, click: c.click })
  }
  return out
}

export async function loadConfig(themeDir) {
  try {
    return JSON.parse(await readFile(path.join(themeDir, 'themeboard.json'), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return {}
    throw new Error(`themeboard.json is not valid JSON: ${err.message}`)
  }
}

export async function discoverFrames({ themeDir, fetchText, fetchStatus }) {
  const templates = await listTemplates(themeDir)
  if (!templates || !templates.length) {
    throw new Error(`No templates/ folder in ${themeDir}. Run themeboard inside a theme, or pass --dir.`)
  }
  const [handles, config] = await Promise.all([getHandles(fetchText), loadConfig(themeDir)])
  const built = buildFrames(templates, handles, config)
  let { frames } = built
  const { skipped, components } = built

  // New customer accounts send /account/* to Shopify's own login, so the theme's
  // classic login and register templates never render. Say so instead of showing a 404.
  if (fetchStatus) {
    const account = frames.filter((f) => f.group === 'Account')
    const results = await Promise.all(account.map((f) => fetchStatus(f.path).catch(() => 0)))
    account.forEach((f, n) => {
      if (results[n] >= 300 && results[n] < 400) {
        skipped.push({ template: f.template, reason: 'This store uses new customer accounts, so this template is not rendered' })
        frames = frames.filter((x) => x !== f)
      }
    })
  }
  return { frames, skipped, components, handles }
}
