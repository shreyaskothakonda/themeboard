// Shared helpers for building the interface from ui-sdk's web components.

import { icon as drawIcon } from './icons.js'

export const $ = (sel) => document.querySelector(sel)

const PROPS = new Set(['checked', 'disabled', 'hidden', 'readOnly', 'value'])

export function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v)
    // ui-* elements upgrade after they connect, so a property set now would shadow their own: use attributes.
    else if (PROPS.has(k) && !tag.includes('-')) node[k] = v
    else node.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)))
  }
  return node
}

export const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false))

export async function ready(el) {
  await customElements.whenDefined(el.localName)
  return el
}

/** A ui-button around a native button. `onAction` runs on press; a returned Promise keeps it pending. */
export function button(label, onAction, { variant, disabled, attrs = {}, cls, icon } = {}) {
  const inner = h('button', { 'data-variant': variant, class: cls, ...attrs }, icon ? drawIcon(icon) : null, label)
  const wrap = h('ui-button', { disabled }, inner)
  wrap.addEventListener('action', (e) => {
    const out = onAction(e)
    if (out && typeof out.then === 'function') e.detail.waitUntil(out)
  })
  return wrap
}

export async function openDialog(id) {
  const dialog = await ready(document.getElementById(id))
  if (!dialog.api.isOpen()) dialog.api.open()
  return dialog
}

/** One tooltip for every element with data-tip, opened from code so each button keeps a single owner. */
export function wireTooltips(root = document) {
  const tip = $('#tip')
  const text = $('#tipText')
  const keys = $('#tipKeys')
  let current = null
  const show = (el) => {
    if (current === el) return
    current = el
    text.textContent = el.dataset.tip
    keys.textContent = el.dataset.keys || ''
    keys.hidden = !el.dataset.keys
    ready(tip).then(() => tip.api.open({ anchor: el }))
  }
  const hide = (el) => {
    if (current !== el) return
    current = null
    ready(tip).then(() => tip.api.close())
  }
  root.addEventListener('pointerover', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]')
    if (el) show(el)
  })
  root.addEventListener('pointerout', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]')
    if (el && !el.contains(e.relatedTarget)) hide(el)
  })
  root.addEventListener('focusin', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]')
    if (el && el.matches(':focus-visible')) show(el)
  })
  root.addEventListener('focusout', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]')
    if (el) hide(el)
  })
  root.addEventListener('pointerdown', () => current && hide(current))
}

/** True while focus or the event is inside a control that owns its keys. */
export const ownsKeys = (target) =>
  Boolean(target.closest && target.closest('input, textarea, select, [contenteditable], ui-dialog-content, ui-select-content, [data-slot="select-content"]'))
