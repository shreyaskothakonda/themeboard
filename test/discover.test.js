import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildFrames, discoverFrames, getHandles, parseTemplate } from '../src/discover.js'
import { parseArgs } from '../src/cli.js'
import { lockVh, lockVhInHtml } from '../src/vh.js'

const sitemap = {
  '/sitemap.xml': `<sitemapindex>
    <sitemap><loc>https://shop.example/sitemap_products_1.xml?from=1&amp;to=2</loc></sitemap>
    <sitemap><loc>https://shop.example/sitemap_pages_1.xml?from=1&amp;to=2</loc></sitemap>
    <sitemap><loc>https://shop.example/sitemap_collections_1.xml?from=1&amp;to=2</loc></sitemap>
    <sitemap><loc>https://shop.example/sitemap_blogs_1.xml</loc></sitemap>
  </sitemapindex>`,
  '/sitemap_products_1.xml?from=1&to=2': `<urlset><url><loc>https://shop.example/products/red-cake</loc></url><url><loc>https://shop.example/products/blue-cake</loc></url></urlset>`,
  '/sitemap_pages_1.xml?from=1&to=2': `<urlset><url><loc>https://shop.example/pages/about</loc></url><url><loc>https://shop.example/pages/faq</loc></url></urlset>`,
  '/sitemap_collections_1.xml?from=1&to=2': `<urlset><url><loc>https://shop.example/collections/cakes</loc></url></urlset>`,
  '/sitemap_blogs_1.xml': `<urlset><url><loc>https://shop.example/blogs/news</loc></url><url><loc>https://shop.example/blogs/news/hello</loc></url></urlset>`,
}
const fetchText = async (p) => {
  if (sitemap[p]) return sitemap[p]
  throw new Error(`404 ${p}`)
}

test('parseTemplate splits type and suffix', () => {
  assert.deepEqual(parseTemplate('index'), { type: 'index', suffix: '' })
  assert.deepEqual(parseTemplate('page.about'), { type: 'page', suffix: 'about' })
  assert.deepEqual(parseTemplate('collection.products-listing'), { type: 'collection', suffix: 'products-listing' })
  assert.deepEqual(parseTemplate('customers/login'), { type: 'customers/login', suffix: '' })
})

test('getHandles reads products, pages, collections, blogs and articles from the sitemap', async () => {
  const h = await getHandles(fetchText)
  assert.deepEqual(h.products, ['red-cake', 'blue-cake'])
  assert.deepEqual(h.pages, ['about', 'faq'])
  assert.deepEqual(h.collections, ['cakes'])
  assert.deepEqual(h.blogs, ['news'])
  assert.deepEqual(h.articles, ['news/hello'])
})

test('getHandles falls back to products.json when the sitemap fails', async () => {
  const h = await getHandles(async (p) => {
    if (p.startsWith('/products.json')) return JSON.stringify({ products: [{ handle: 'x' }] })
    throw new Error('no')
  })
  assert.deepEqual(h.products, ['x'])
})

test('buildFrames maps templates to real URLs and explains what it skips', async () => {
  const handles = await getHandles(fetchText)
  const templates = ['404', 'cart', 'collection', 'index', 'page', 'page.about', 'page.faq-extra', 'password', 'product', 'product.gift', 'customers/order']
  const { frames, skipped } = buildFrames(templates, handles)
  const byTemplate = Object.fromEntries(frames.map((f) => [f.template, f.path]))
  assert.equal(byTemplate.index, '/')
  assert.equal(byTemplate.product, '/products/red-cake')
  assert.equal(byTemplate['product.gift'], '/products/red-cake?view=gift')
  assert.equal(byTemplate.collection, '/collections/all')
  assert.equal(byTemplate['page.about'], '/pages/about?view=about')
  assert.equal(byTemplate['page.faq-extra'], '/pages/faq?view=faq-extra')
  assert.equal(byTemplate.cart, '/cart')
  assert.equal(byTemplate['404'], '/themeboard-404-probe')
  assert.ok(skipped.some((s) => s.template === 'password'))
  assert.ok(skipped.some((s) => s.template === 'customers/order'))
  // Order: Home first, then Shop in storefront order.
  assert.equal(frames[0].template, 'index')
  const shop = frames.filter((f) => f.group === 'Shop').map((f) => f.template)
  assert.deepEqual(shop, ['collection', 'product', 'product.gift', 'cart'])
})

test('default page template is skipped when every page uses a custom template', () => {
  const { frames, skipped } = buildFrames(['page', 'page.about', 'page.faq'], { products: [], collections: [], pages: ['about', 'faq'], blogs: [], articles: [] })
  assert.ok(!frames.some((f) => f.template === 'page'))
  assert.ok(skipped.some((s) => s.template === 'page'))
})

test('templates with no content are skipped, not broken', () => {
  const empty = { products: [], collections: [], pages: [], blogs: [], articles: [] }
  const { frames, skipped } = buildFrames(['product', 'collection.featured', 'blog', 'article', 'page.about'], empty)
  assert.equal(frames.length, 0)
  assert.equal(skipped.length, 5)
})

test('config can hide templates and add custom frames', () => {
  const handles = { products: ['p'], collections: [], pages: [], blogs: [], articles: [] }
  const { frames, skipped } = buildFrames(['index', 'product'], handles, {
    exclude: ['product'],
    frames: [
      { label: 'Gift card', path: '/products/gift', group: 'Shop' },
      { label: 'Other site', path: '//example.com/x' },
      { label: 'Absolute', path: 'https://example.com' },
      { label: 'Backslash', path: '/\\example.com' },
      { label: 'Relative', path: 'products/gift' },
    ],
  })
  assert.deepEqual(frames.map((f) => f.label).sort(), ['Gift card', 'Home'], 'only paths on the dev server are framed')
  assert.equal(skipped[0].reason, 'Hidden in themeboard.json')
})

test('discoverFrames reads templates from a theme folder and a config file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tc-'))
  await mkdir(path.join(dir, 'templates', 'customers'), { recursive: true })
  for (const f of ['index.json', 'product.json', 'customers/login.json']) await writeFile(path.join(dir, 'templates', f), '{}')
  await writeFile(path.join(dir, 'themeboard.json'), JSON.stringify({ exclude: ['customers/login'] }))
  const { frames } = await discoverFrames({ themeDir: dir, fetchText })
  assert.deepEqual(frames.map((f) => f.template), ['index', 'product'])
})

test('discoverFrames explains a folder that is not a theme', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tc-'))
  await assert.rejects(discoverFrames({ themeDir: dir, fetchText }), /No templates\/ folder/)
})

test('parseArgs', () => {
  const o = parseArgs(['--store', 'a.myshopify.com', '--port', '9400', '--open', '--', '--theme', '12'])
  assert.equal(o.store, 'a.myshopify.com')
  assert.equal(o.dev, true)
  assert.equal(o.port, 9400)
  assert.equal(o.open, true)
  assert.deepEqual(o.passthrough, ['--theme', '12'])
  assert.equal(o.target, 'http://127.0.0.1:9292')
  assert.equal(o.edit, false, 'editing is opt-in')
  assert.equal(parseArgs(['--edit']).edit, true)
  assert.equal(parseArgs(['--dev-port', '9500']).target, 'http://127.0.0.1:9500')
  assert.throws(() => parseArgs(['--nope']), /Unknown option/)
  assert.throws(() => parseArgs(['--port']), /needs a value/)
  assert.throws(() => parseArgs(['--port', 'abc']), /port number/)
})

test('lockVh pins vh units to the device screen height', () => {
  assert.equal(lockVh('.a{min-height:100vh}'), '.a{min-height:calc(100 * var(--tc-vh, 1vh))}')
  assert.equal(lockVh('.a{height:calc(100dvh - 80px)}'), '.a{height:calc(calc(100 * var(--tc-vh, 1vh)) - 80px)}')
  assert.equal(lockVh('.a{margin-top:-10.5svh}'), '.a{margin-top:calc(-10.5 * var(--tc-vh, 1vh))}')
  assert.equal(lockVh('.a{top:50vw;width:50%}'), '.a{top:50vw;width:50%}')
})

test('lockVh leaves media and supports conditions alone', () => {
  const css = '@media (min-height: 50vh){.a{height:100vh}}@supports (height:100dvh){.b{height:100dvh}}'
  assert.equal(
    lockVh(css),
    '@media (min-height: 50vh){.a{height:calc(100 * var(--tc-vh, 1vh))}}@supports (height:100dvh){.b{height:calc(100 * var(--tc-vh, 1vh))}}',
  )
})

test('lockVhInHtml rewrites style blocks and attributes only', () => {
  const html = '<style>.a{height:100vh}</style><div style="min-height:60vh">100vh in text</div>'
  assert.equal(
    lockVhInHtml(html),
    '<style>.a{height:calc(100 * var(--tc-vh, 1vh))}</style><div style="min-height:calc(60 * var(--tc-vh, 1vh))">100vh in text</div>',
  )
})

test('product and article frames list every product and article as choices', () => {
  const handles = { products: ['opera-modern', 'ultimate-ferrero'], collections: [], pages: [], blogs: ['news'], articles: ['news/first-post', 'news/second-post'] }
  const { frames } = buildFrames(['product', 'product.gift', 'article', 'cart'], handles)
  const product = frames.find((f) => f.template === 'product')
  assert.deepEqual(product.choices.map((c) => c.path), ['/products/opera-modern', '/products/ultimate-ferrero'])
  assert.equal(product.choices[0].label, 'Opera Modern')
  assert.ok(frames.find((f) => f.template === 'product.gift').choices.every((c) => c.path.endsWith('?view=gift')))
  assert.deepEqual(frames.find((f) => f.template === 'article').choices.map((c) => c.label), ['News / First Post', 'News / Second Post'])
  assert.equal(frames.find((f) => f.template === 'cart').choices, undefined)
})

test('the default collection shows /collections/all and alternates pick a real collection', () => {
  const handles = { products: [], collections: ['all', 'cakes', 'cookies'], pages: [], blogs: [], articles: [] }
  const { frames } = buildFrames(['collection', 'collection.products-listing', 'collection.cookies'], handles)
  const by = Object.fromEntries(frames.map((f) => [f.template, f]))
  assert.equal(by.collection.path, '/collections/all')
  assert.deepEqual(by.collection.choices.map((c) => c.path), ['/collections/all', '/collections/cakes', '/collections/cookies'])
  assert.equal(by['collection.products-listing'].path, '/collections/cakes?view=products-listing')
  assert.equal(by['collection.cookies'].path, '/collections/cookies?view=cookies')
  assert.deepEqual(by['collection.products-listing'].choices.map((c) => c.path), ['/collections/cakes?view=products-listing', '/collections/cookies?view=products-listing'])

  const home = buildFrames(['collection.products-listing'], { ...handles, collections: ['frontpage', 'cakes'] })
  assert.equal(home.frames[0].path, '/collections/cakes?view=products-listing', 'the built-in home page collection is not the default')
  assert.equal(buildFrames(['collection.x'], { ...handles, collections: ['frontpage'] }).frames[0].path, '/collections/frontpage?view=x')

  const none = buildFrames(['collection', 'collection.products-listing'], { ...handles, collections: [] })
  assert.equal(none.frames[0].path, '/collections/all', 'a store with no collections still has /collections/all')
  assert.deepEqual(none.skipped.map((s) => s.template), ['collection.products-listing'])
})
