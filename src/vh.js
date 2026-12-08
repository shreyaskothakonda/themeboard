const VH = /(-?\d*\.?\d+)(svh|lvh|dvh|vh)\b/g

/**
 * Rewrite vh units so they follow --tc-vh (one percent of the device's screen
 * height) instead of the iframe's height. Frames are as tall as the whole page,
 * so without this a hero set to 100vh grows with its own frame and never settles.
 * Units in at-rule preludes (@media, @supports) are left alone: var() is not
 * allowed there, and those conditions should still see the real viewport.
 */
export function lockVh(css) {
  let out = ''
  let last = 0
  for (const m of css.matchAll(VH)) {
    const at = m.index
    const cut = Math.max(css.lastIndexOf('{', at), css.lastIndexOf('}', at), css.lastIndexOf(';', at))
    if (css.slice(cut + 1, at).trimStart().startsWith('@')) continue
    out += `${css.slice(last, at)}calc(${m[1]} * var(--tc-vh, 1vh))`
    last = at + m[0].length
  }
  return out + css.slice(last)
}

/** Apply lockVh to inline <style> blocks and style="" attributes in an HTML page. */
export function lockVhInHtml(html) {
  return html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_, open, css, close) => open + lockVh(css) + close)
    .replace(/(\sstyle=")([^"]*)(")/gi, (m, open, css, close) => (/\d(svh|lvh|dvh|vh)\b/.test(css) ? open + lockVh(css) + close : m))
}
