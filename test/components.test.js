import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labelOf } from '../viewer/components.js'
import { buildFrames, configComponents } from '../src/discover.js'

test('component labels read like names, without section ids or filler words', () => {
  assert.equal(labelOf('cart-drawer'), 'Cart drawer')
  assert.equal(labelOf('HeaderMenuDrawer'), 'Header menu drawer')
  assert.equal(labelOf('SearchPopup'), 'Search popup')
  assert.equal(labelOf('Details-menu-drawer-container'), 'Menu drawer')
  assert.equal(labelOf('pickup-drawer-template--2771__main_buy_buttons'), 'Pickup drawer')
  assert.equal(labelOf('QuickCheckout-template--28609565393066__main'), 'Quick checkout')
  assert.equal(labelOf(''), 'Pop-up')
})

test('themeboard.json components need a label and a selector, and stay on the dev server', () => {
  const list = configComponents({
    components: [
      { label: 'Newsletter', click: '[data-newsletter-open]' },
      { label: 'Size guide', path: '/products/tee', click: '.size-guide-link' },
      { label: 'Newsletter', path: '/pages/x', click: '#again' },
      { label: 'Elsewhere', path: '//example.com', click: 'a' },
      { label: 'No selector', path: '/' },
      { click: 'a' },
    ],
  })
  assert.deepEqual(
    list.map((c) => [c.key, c.path]),
    [
      ['custom-newsletter', '/'],
      ['custom-size-guide', '/products/tee'],
      ['custom-newsletter-2', '/pages/x'],
    ],
  )
  assert.deepEqual(configComponents({ components: 'nope' }), [])
  assert.deepEqual(buildFrames(['index'], { products: [], collections: [], pages: [], blogs: [], articles: [] }).components, [])
})
