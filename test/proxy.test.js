import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startCanvas } from '../src/server.js'

let upstream, canvas, themeDir
const sseClients = new Set()

const page = (title) =>
  `<!doctype html><html><head><title>${title}</title>` +
  `<script id="hot-reload-client" src="/cdn/shopifycloud/theme-hot-reload/theme-hot-reload.js" defer></script></head>` +
  `<body><a href="http://127.0.0.1:UPSTREAM/cart">cart</a></body></html>`

before(async () => {
  upstream = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const origin = `http://${req.headers.host}`
    if (req.headers.accept === 'text/event-stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(`data: ${JSON.stringify({ type: 'open' })}\n\n`)
      sseClients.add(res)
      res.on('close', () => sseClients.delete(res))
      return
    }
    const html = (code, body, extra = {}) => {
      res.writeHead(code, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        ...extra,
      })
      res.end(body.replace('UPSTREAM', new URL(origin).port))
    }
    if (url.pathname === '/') return html(200, page('Home'))
    if (url.pathname === '/products/a') return html(200, page('Product A'))
    if (url.pathname === '/missing') return html(404, page('Not found'))
    if (url.pathname === '/old') return html(302, '', { location: `${origin}/products/a` })
    if (url.pathname === '/account/login') return html(302, '', { location: '/identity' })
    if (url.pathname === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' })
      return res.end(
        `<sitemapindex><sitemap><loc>https://s.example/sitemap_products_1.xml?from=1&amp;to=2</loc></sitemap></sitemapindex>`,
      )
    }
    if (url.pathname === '/sitemap_products_1.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' })
      return res.end(`<urlset><url><loc>https://s.example/products/a</loc></url></urlset>`)
    }
    res.writeHead(404).end('nope')
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  const target = `http://127.0.0.1:${upstream.address().port}`

  themeDir = await mkdtemp(path.join(tmpdir(), 'tc-proxy-'))
  await mkdir(path.join(themeDir, 'templates', 'customers'), { recursive: true })
  for (const f of ['product.json', 'customers/login.json']) await writeFile(path.join(themeDir, 'templates', f), '{}')
  await writeFile(path.join(themeDir, 'templates', 'index.json'), JSON.stringify({ sections: { hero: { type: 'hero', settings: { heading: 'Hi' } } }, order: ['hero'] }, null, 2) + '\n')
  await mkdir(path.join(themeDir, 'sections'))
  await writeFile(path.join(themeDir, 'sections', 'hero.liquid'), '{% schema %}{"name":"Hero","settings":[{"type":"text","id":"heading","label":"Heading"}]}{% endschema %}')
  canvas = await startCanvas({ target, port: 19300, themeDir, edit: true })
})

after(async () => {
  for (const c of sseClients) c.destroy()
  canvas.server.closeAllConnections()
  await new Promise((r) => canvas.server.close(r))
  await new Promise((r) => upstream.close(r))
})

const base = () => `http://127.0.0.1:${canvas.port}`

test('framed pages lose the frame blockers and the per-page hot reload client', async () => {
  const res = await fetch(`${base()}/`, { headers: { accept: 'text/html' } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-frame-options'), null)
  assert.ok(!/frame-ancestors/.test(res.headers.get('content-security-policy')))
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/)
  const body = await res.text()
  assert.ok(!body.includes('theme-hot-reload'))
  assert.match(body, /<meta name="themeboard-status" content="200">/)
  assert.match(body, /frameElement/, 'window.innerHeight is pinned inside frames')
  assert.ok(body.includes(`href="${base()}/cart"`), 'absolute dev server links point back at the canvas origin')
})

test('error statuses are passed through and tagged', async () => {
  const res = await fetch(`${base()}/missing`, { headers: { accept: 'text/html' } })
  assert.equal(res.status, 404)
  assert.match(await res.text(), /content="404"/)
})

test('redirects stay on the canvas origin', async () => {
  const res = await fetch(`${base()}/old`, { redirect: 'manual', headers: { accept: 'text/html' } })
  assert.equal(res.status, 302)
  assert.equal(res.headers.get('location'), '/products/a')
})

test('one hot reload stream is relayed event by event', async () => {
  const res = await fetch(`${base()}/`, { headers: { accept: 'text/event-stream' } })
  assert.equal(res.headers.get('content-type'), 'text/event-stream')
  const reader = res.body.getReader()
  const read = async () => new TextDecoder().decode((await reader.read()).value)
  assert.match(await read(), /"type":"open"/)
  for (let n = 0; n < 50 && !sseClients.size; n++) await new Promise((r) => setTimeout(r, 10))
  for (const c of sseClients) c.write(`data: ${JSON.stringify({ type: 'update', key: 'assets/base.css' })}\n\n`)
  assert.match(await read(), /"key":"assets\/base.css"/)
  await reader.cancel()
})

test('the viewer and frames api are served', async () => {
  const html = await (await fetch(`${base()}/__canvas/`)).text()
  assert.match(html, /<title>Themeboard<\/title>/)
  const api = await (await fetch(`${base()}/__canvas/api/frames`)).json()
  assert.equal(api.error, undefined)
  const paths = api.frames.map((f) => f.path)
  assert.deepEqual(paths, ['/', '/products/a'])
  assert.equal(api.edit, true)
  assert.ok(api.skipped.some((s) => s.template === 'customers/login' && /new customer accounts/.test(s.reason)))
})

test('viewer files cannot escape their folder', async () => {
  const res = await fetch(`${base()}/__canvas/..%2Fpackage.json`)
  assert.ok([403, 404].includes(res.status))
})

test('a dead dev server gives a readable 502', async () => {
  const dead = await startCanvas({ target: 'http://127.0.0.1:1', port: 19400, themeDir })
  const res = await fetch(`http://127.0.0.1:${dead.port}/`)
  assert.equal(res.status, 502)
  assert.match(await res.text(), /could not reach the dev server/)
  await new Promise((r) => dead.server.close(r))
})

const post = (route, body, headers = {}) =>
  fetch(`${base()}/__canvas/api/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-themeboard': '1', ...headers },
    body: JSON.stringify(body),
  })
const heroEdit = (value) => ({ file: 'templates/index.json', path: ['sections', 'hero', 'settings', 'heading'], value })

test('the editor api reads sections and writes settings for the canvas page', async () => {
  const sec = await (await fetch(`${base()}/__canvas/api/section?template=index&id=shopify-section-template--1__hero`)).json()
  assert.equal(sec.editable, true)
  assert.equal(sec.settings[0].value, 'Hi')
  const res = await post('edit', heroEdit('Changed'))
  assert.equal(res.status, 200)
  assert.match(await readFile(path.join(themeDir, 'templates/index.json'), 'utf8'), /"Changed"/)
  const undo = await post('undo', {})
  assert.equal(undo.status, 200)
  assert.match(await readFile(path.join(themeDir, 'templates/index.json'), 'utf8'), /"Hi"/)
})

test('writes need the canvas header and refuse other origins and hosts', async () => {
  const bare = await fetch(`${base()}/__canvas/api/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(heroEdit('Evil')) })
  assert.equal(bare.status, 403)
  const foreign = await post('edit', heroEdit('Evil'), { origin: 'https://evil.example' })
  assert.equal(foreign.status, 403)
  const rebound = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: canvas.port, path: '/__canvas/api/theme-settings', headers: { host: 'evil.example:80' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(rebound, 403)
  assert.match(await readFile(path.join(themeDir, 'templates/index.json'), 'utf8'), /"Hi"/)
})

test('without --edit the whole API is off, reads included', async () => {
  const off = await startCanvas({ target: 'http://127.0.0.1:1', port: 19500, themeDir })
  const headers = { 'content-type': 'application/json', 'x-themeboard': '1' }
  for (const [route, body] of [['edit', heroEdit('x')], ['undo', {}], ['git/commit', { files: ['a'], message: 'm' }]]) {
    const res = await fetch(`http://127.0.0.1:${off.port}/__canvas/api/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal(res.status, 403, route)
  }
  for (const route of ['theme-settings', 'git/status', 'git/diff?file=templates/index.json']) {
    assert.equal((await fetch(`http://127.0.0.1:${off.port}/__canvas/api/${route}`)).status, 403, route)
  }
  await new Promise((r) => off.server.close(r))
})

test('the browser cannot push or pull', async () => {
  const headers = { 'content-type': 'application/json', 'x-themeboard': '1' }
  for (const route of ['git/push', 'git/pull']) {
    const res = await fetch(`http://127.0.0.1:${canvas.port}/__canvas/api/${route}`, { method: 'POST', headers, body: '{}' })
    assert.equal(res.status, 404, route)
  }
})
