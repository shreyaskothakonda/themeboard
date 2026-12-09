// Device emulation injected at the top of every framed page.
//
// A frame is as wide as the device but as tall as the whole page, so the page
// would otherwise see a 390 by 9000 window with a mouse. This makes it see the
// device instead: its screen height, touch input, a phone or tablet user agent,
// media queries answered for that screen, and fixed elements pinned to the
// first screen rather than the bottom of the page.
//
// Both functions are serialized into the page with toString(), so they must not
// close over anything from this module.

/**
 * Answer the media features a frame gets wrong for the emulated device and
 * leave everything else (width, prefers-*, print) to the browser. Width is
 * right already: the frame is the device's width.
 */
export function rewriteMedia(query, env) {
  if (!/height|aspect|orientation|hover|pointer|device-width/i.test(query)) return query
  const YES = '(min-width: 0px)'
  const NO = '(max-width: -1px)'
  const ratio = env.w / env.h
  const px = (s) => {
    const m = /^\s*(-?\d*\.?\d+)\s*(px|em|rem)?\s*$/i.exec(s)
    if (!m) return null
    return Number(m[1]) * (m[2] && m[2].toLowerCase() !== 'px' ? 16 : 1)
  }
  const num = (s) => {
    const m = /^\s*(\d*\.?\d+)\s*(?:\/\s*(\d*\.?\d+))?\s*$/.exec(s)
    return m ? Number(m[1]) / (m[2] ? Number(m[2]) : 1) : null
  }
  const sizes = { height: env.h, 'device-height': env.h, 'device-width': env.w }
  const ratios = { 'aspect-ratio': ratio, 'device-aspect-ratio': ratio }
  const read = (name, text) => {
    if (name in sizes) return [sizes[name], px(text)]
    if (name in ratios) return [ratios[name], num(text)]
    return null
  }
  const cmp = (a, op, b) =>
    op === '<' ? a < b : op === '<=' ? a <= b + 1e-9 : op === '>' ? a > b : op === '>=' ? a >= b - 1e-9 : Math.abs(a - b) < 1e-6

  const answer = (body) => {
    const plain = /^\s*(min-|max-)?([a-z-]+)\s*(?::\s*(.+?))?\s*$/i.exec(body)
    if (plain) {
      const [, prefix, rawName, value] = plain
      const name = rawName.toLowerCase()
      if (/^(any-)?hover$/.test(name)) {
        if (!env.touch) return null
        return value === undefined ? false : value.trim().toLowerCase() === 'none'
      }
      if (/^(any-)?pointer$/.test(name)) {
        if (!env.touch) return null
        return value === undefined ? true : value.trim().toLowerCase() === 'coarse'
      }
      if (name === 'orientation') {
        if (prefix || value === undefined) return null
        return value.trim().toLowerCase() === (env.h >= env.w ? 'portrait' : 'landscape')
      }
      if (value === undefined) return prefix ? null : name in sizes ? true : null
      const pair = read(name, value)
      if (!pair || pair[1] === null) return null
      return cmp(pair[0], prefix ? (prefix.toLowerCase() === 'min-' ? '>=' : '<=') : '=', pair[1])
    }
    // Range syntax: (height > 600px), (600px <= height < 900px), (1/1 < aspect-ratio).
    const parts = body.split(/(<=|>=|<|>|=)/).map((s) => s.trim())
    if (parts.length !== 3 && parts.length !== 5) return null
    const at = parts.findIndex((p, i) => i % 2 === 0 && /^[a-z-]+$/i.test(p))
    if (at === -1) return null
    const name = parts[at].toLowerCase()
    if (!(name in sizes) && !(name in ratios)) return null
    const actual = read(name, '0')[0]
    const value = (s) => read(name, s)[1]
    const flip = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' }
    if (parts.length === 3) {
      if (at === 0) {
        const v = value(parts[2])
        return v === null ? null : cmp(actual, parts[1], v)
      }
      const v = value(parts[0])
      return v === null ? null : cmp(actual, flip[parts[1]], v)
    }
    if (at !== 2) return null
    const lo = value(parts[0])
    const hi = value(parts[4])
    if (lo === null || hi === null) return null
    return cmp(actual, flip[parts[1]], lo) && cmp(actual, parts[3], hi)
  }

  return query.replace(/\(([^()]*)\)/g, (whole, body) => {
    const result = answer(body)
    return result === null ? whole : result ? YES : NO
  })
}

export function emulate(rewriteMedia) {
  const frame = window.frameElement
  if (!frame || !frame.dataset.tcH) return
  const d = frame.dataset
  const env = { w: Number(d.tcW) || window.innerWidth, h: Number(d.tcH), touch: d.tcDevice === 'mobile' || d.tcDevice === 'tablet' }
  const define = (obj, key, value) => {
    try {
      Object.defineProperty(obj, key, { configurable: true, get: () => value })
    } catch {}
  }

  // Viewport metrics: one screen of the device, not the frame's full height.
  for (const k of ['innerHeight', 'outerHeight']) define(window, k, env.h)
  define(window, 'outerWidth', env.w)
  if (window.visualViewport) define(window.visualViewport, 'height', env.h)
  for (const k of ['width', 'availWidth']) define(screen, k, env.w)
  for (const k of ['height', 'availHeight']) define(screen, k, env.h)
  const root = document.documentElement
  define(root, 'clientHeight', env.h)
  root.style.setProperty('--tc-vh', `${env.h / 100}px`)

  // Fixed elements resolve against the nearest layout container, so pinning the
  // root to one screen keeps a bottom bar or a drawer on the first screen. The
  // page still overflows the root, so the frame stays as tall as the content.
  // Scrollbars are hidden: phones overlay them, and the frame never scrolls.
  const pin = document.createElement('style')
  pin.dataset.themeboard = ''
  pin.textContent = `html{height:${env.h}px!important;contain:layout!important;scrollbar-width:none!important}html::-webkit-scrollbar{display:none}`
  ;(document.head || root).append(pin)

  if (env.touch) {
    define(navigator, 'maxTouchPoints', 5)
    if (!('ontouchstart' in window)) window.ontouchstart = null
    const ua =
      d.tcDevice === 'tablet'
        ? 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
    define(navigator, 'userAgent', ua)
    define(navigator, 'appVersion', ua.slice(8))
    define(navigator, 'platform', d.tcDevice === 'tablet' ? 'iPad' : 'iPhone')
    define(navigator, 'vendor', 'Apple Computer, Inc.')
  }

  // Media queries in scripts.
  const matchMedia = window.matchMedia.bind(window)
  window.matchMedia = (q) => matchMedia(rewriteMedia(String(q), env))

  // Media queries in stylesheets and media attributes. The original text is kept
  // so a rewritten rule is never rewritten twice.
  const original = new WeakMap()
  const fix = (list) => {
    const was = original.get(list) ?? list.mediaText
    const now = rewriteMedia(was, env)
    if (now !== list.mediaText) {
      original.set(list, was)
      list.mediaText = now
    }
  }
  const walk = (rules) => {
    for (const rule of rules) {
      if (rule.media && rule.media.mediaText) fix(rule.media)
      if (rule.styleSheet) sheet(rule.styleSheet)
      if (rule.cssRules) walk(rule.cssRules)
    }
  }
  // Rewriting is idempotent, so a sheet seen half parsed is simply walked again later.
  const sheet = (s) => {
    if (!s) return
    let rules
    try {
      rules = s.cssRules
    } catch {
      return
    }
    if (s.media && s.media.mediaText) fix(s.media)
    walk(rules)
  }
  const attrs = (el) => {
    const media = el.getAttribute('media')
    if (!media) return
    const was = el.dataset.tcMedia ?? media
    const now = rewriteMedia(was, env)
    if (now !== media) {
      el.dataset.tcMedia = was
      el.setAttribute('media', now)
    }
  }
  const scan = () => {
    for (const s of document.styleSheets) sheet(s)
    for (const el of document.querySelectorAll('link[media], style[media], source[media]')) attrs(el)
  }
  new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue
        if (n.matches('link[media], style[media], source[media]')) attrs(n)
        if (n.querySelectorAll) for (const el of n.querySelectorAll('source[media]')) attrs(el)
        if (n.sheet) sheet(n.sheet)
      }
      // A style element whose text changed gets a new sheet.
      if (r.target.sheet) sheet(r.target.sheet)
    }
  }).observe(document, { childList: true, subtree: true })
  document.addEventListener('load', (e) => e.target.sheet && sheet(e.target.sheet), true)
  document.addEventListener('DOMContentLoaded', () => {
    scan()
    unroll()
  })
  window.addEventListener('load', () => {
    scan()
    unroll()
    setTimeout(sweep, 400)
  })

  // Some themes lock html and body to one screen and scroll an inner wrapper
  // instead. The frame can only grow with the document, so let that wrapper
  // and everything above it take the content's full height.
  let scroller = null
  function unroll() {
    if (scroller || !document.body) return
    const scrolls = (el) => {
      const cs = getComputedStyle(el)
      // Drawers and modals are fixed or hidden, never the page itself.
      if (cs.position === 'fixed' || cs.visibility === 'hidden') return false
      if (!/auto|scroll/.test(cs.overflowY) || el.scrollHeight <= el.clientHeight + 50) return false
      const r = el.getBoundingClientRect()
      return r.height >= env.h * 0.8 && r.width >= env.w * 0.9
    }
    const find = (el, depth) => {
      for (const c of el.children) {
        if (scrolls(c)) return c
        if (depth < 3) {
          const hit = find(c, depth + 1)
          if (hit) return hit
        }
      }
      return null
    }
    scroller = find(document.body, 0)
    if (!scroller) return
    scroller.dataset.themeboardScroller = ''
    for (let el = scroller.parentElement; el && el !== root; el = el.parentElement) el.dataset.themeboardUnclip = ''
    const style = document.createElement('style')
    style.dataset.themeboard = ''
    style.textContent =
      '[data-themeboard-scroller],[data-themeboard-unclip]{height:auto!important;max-height:none!important;overflow:visible!important}' +
      'html{overflow:visible!important}'
    ;(document.head || root).append(style)
  }

  // The frame shows the whole page but never scrolls, so scroll-triggered
  // reveals and lazy loaders would never fire. Walk a pretend scroll position
  // down the page a half screen at a time, as a reader would, then back to the top.
  async function sweep() {
    let y = 0
    const targets = [
      [window, 'scrollY'],
      [window, 'pageYOffset'],
      [root, 'scrollTop'],
      [document.body, 'scrollTop'],
      [scroller, 'scrollTop'],
    ].filter(([o]) => o)
    const saved = targets.map(([o, k]) => Object.getOwnPropertyDescriptor(o, k))
    const fire = () => {
      window.dispatchEvent(new Event('scroll'))
      document.dispatchEvent(new Event('scroll'))
      if (scroller) scroller.dispatchEvent(new Event('scroll'))
    }
    const wait = () => new Promise((r) => setTimeout(r, 80))
    try {
      for (const [o, k] of targets) Object.defineProperty(o, k, { configurable: true, get: () => y, set() {} })
      for (; y < root.scrollHeight - env.h; y += env.h / 2) {
        fire()
        await wait()
      }
      y = Math.max(0, root.scrollHeight - env.h)
      fire()
      await wait()
    } finally {
      y = 0
      fire()
      await wait()
      targets.forEach(([o, k], i) => (saved[i] ? Object.defineProperty(o, k, saved[i]) : delete o[k]))
      fire()
      // The viewer opens drawers and pop-ups only once the page has settled.
      window.__themeboardSettled = true
      window.dispatchEvent(new Event('themeboard:settled'))
    }
  }
}

export const EMULATE_SCRIPT = `<script data-themeboard>(${emulate})(${rewriteMedia})</script>`
