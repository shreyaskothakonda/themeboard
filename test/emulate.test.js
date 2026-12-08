import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rewriteMedia, EMULATE_SCRIPT } from '../src/emulate.js'

const YES = '(min-width: 0px)'
const NO = '(max-width: -1px)'
const phone = { w: 390, h: 844, touch: true }
const desktop = { w: 1440, h: 900, touch: false }

test('queries with nothing to emulate are returned untouched', () => {
  for (const q of ['screen and (min-width: 750px)', '(prefers-reduced-motion: reduce)', 'print', '(-webkit-min-device-pixel-ratio: 2)', '(width >= 990px)']) {
    assert.equal(rewriteMedia(q, phone), q)
  }
})

test('touch devices have no hover and a coarse pointer', () => {
  assert.equal(rewriteMedia('(hover: hover)', phone), NO)
  assert.equal(rewriteMedia('(hover: none)', phone), YES)
  assert.equal(rewriteMedia('(any-hover: hover)', phone), NO)
  assert.equal(rewriteMedia('(hover)', phone), NO)
  assert.equal(rewriteMedia('(pointer: coarse)', phone), YES)
  assert.equal(rewriteMedia('(pointer: fine)', phone), NO)
  assert.equal(rewriteMedia('(any-pointer: coarse)', phone), YES)
  assert.equal(rewriteMedia('screen and (min-width: 750px) and (hover: hover)', phone), `screen and (min-width: 750px) and ${NO}`)
  assert.equal(rewriteMedia('not all and (hover: hover)', phone), `not all and ${NO}`)
})

test('desktop leaves hover and pointer to the browser', () => {
  assert.equal(rewriteMedia('(hover: hover)', desktop), '(hover: hover)')
  assert.equal(rewriteMedia('(pointer: fine)', desktop), '(pointer: fine)')
})

test('height features are answered against the device screen', () => {
  assert.equal(rewriteMedia('(min-height: 800px)', phone), YES)
  assert.equal(rewriteMedia('(max-height: 800px)', phone), NO)
  assert.equal(rewriteMedia('(max-height: 844px)', phone), YES)
  assert.equal(rewriteMedia('(min-height: 50em)', phone), YES)
  assert.equal(rewriteMedia('(max-height: 60rem)', desktop), YES)
  assert.equal(rewriteMedia('(min-device-height: 900px)', phone), NO)
  assert.equal(rewriteMedia('(max-device-width: 480px)', phone), YES)
  assert.equal(rewriteMedia('(height)', phone), YES)
})

test('range syntax works in either direction and between two values', () => {
  assert.equal(rewriteMedia('(height > 600px)', phone), YES)
  assert.equal(rewriteMedia('(height <= 600px)', phone), NO)
  assert.equal(rewriteMedia('(600px < height)', phone), YES)
  assert.equal(rewriteMedia('(900px <= height)', phone), NO)
  assert.equal(rewriteMedia('(600px <= height < 900px)', phone), YES)
  assert.equal(rewriteMedia('(600px <= height < 800px)', phone), NO)
  assert.equal(rewriteMedia('(height < 10vh)', phone), '(height < 10vh)')
})

test('orientation and aspect ratio follow the device shape', () => {
  assert.equal(rewriteMedia('(orientation: portrait)', phone), YES)
  assert.equal(rewriteMedia('(orientation: landscape)', phone), NO)
  assert.equal(rewriteMedia('(orientation: landscape)', desktop), YES)
  assert.equal(rewriteMedia('(min-aspect-ratio: 16/9)', desktop), NO)
  assert.equal(rewriteMedia('(max-aspect-ratio: 1/1)', phone), YES)
  assert.equal(rewriteMedia('(aspect-ratio > 1)', desktop), YES)
  assert.equal(rewriteMedia('(aspect-ratio: 16/10)', desktop), YES)
})

test('the injected script parses and holds no closing script tag', () => {
  const body = EMULATE_SCRIPT.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
  assert.doesNotMatch(body, /<\/script/i)
  assert.doesNotThrow(() => new Function(body))
})
