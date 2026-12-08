// Visual editing for themeboard: hover and pick sections on the canvas, edit
// their settings in an inspector, and sync the changed files with git. Every
// change is written to the theme's own JSON files, and shopify theme dev puts it
// back into the frames.

import { icon } from './icons.js'
import { $, button, fill, h, openDialog, ownsKeys, ready } from './ui.js'

function debounce(fn, ms) {
  let t
  return (...a) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...a), ms)
  }
}

async function api(route, { method = 'GET', body } = {}) {
  const headers = method === 'POST' ? { 'content-type': 'application/json', 'x-themeboard': '1' } : {}
  const res = await fetch(`/__canvas/api/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || res.statusText)
  return json
}

const HEX = /^#[0-9a-f]{6}$/i

export function createEditor(ctx) {
  const inspector = $('#inspector')
  const editToggle = $('#editToggle')
  const badge = $('#syncBadge')
  const toast = $('#toast')
  const syncBody = $('#syncBody')

  let on = false
  let hover = null
  let selected = null
  let hoverPending = false
  let toastTimer = 0
  const boxes = new Map()

  function say(message, kind = 'ok') {
    toast.textContent = message
    toast.dataset.kind = kind
    toast.hidden = false
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (toast.hidden = true), kind === 'error' ? 8000 : 2500)
  }

  // ---------- boxes drawn over the frames ----------
  function boxFor(inst) {
    let b = boxes.get(inst)
    if (!b) {
      const screen = inst.el.querySelector('.frame__screen')
      const make = (cls) => {
        const label = h('span', { class: 'edit-box__label' })
        const box = h('div', { class: `edit-box ${cls}`, hidden: true }, label)
        screen.appendChild(box)
        return { box, label }
      }
      const hv = make('edit-box--hover')
      const sel = make('edit-box--selected')
      b = { hover: hv.box, hoverLabel: hv.label, selected: sel.box, selectedLabel: sel.label }
      boxes.set(inst, b)
    }
    return b
  }

  function place(box, label, sec, text) {
    const r = sec.getBoundingClientRect()
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top + (sec.ownerDocument.defaultView.scrollY || 0)}px`, width: `${r.width}px`, height: `${r.height}px` })
    label.textContent = text
    box.hidden = false
  }

  const sectionName = (id) => id.replace(/^shopify-section-/, '').replace(/^(template|sections)--\d+__/, '')

  function sectionAt(inst, clientX, clientY) {
    try {
      const r = inst.iframe.getBoundingClientRect()
      const k = ctx.view().k
      const hit = inst.iframe.contentDocument.elementFromPoint((clientX - r.left) / k, (clientY - r.top) / k)
      return hit ? hit.closest('[id^="shopify-section-"]') : null
    } catch {
      return null
    }
  }

  function clearHover() {
    if (hover) {
      const b = boxes.get(hover.inst)
      if (b) b.hover.hidden = true
    }
    hover = null
  }

  function onHover(inst, e) {
    if (!on || hoverPending) return
    hoverPending = true
    const { clientX, clientY } = e
    requestAnimationFrame(() => {
      hoverPending = false
      const sec = sectionAt(inst, clientX, clientY)
      if (!sec) return clearHover()
      if (hover && hover.inst === inst && hover.id === sec.id) return
      clearHover()
      hover = { inst, id: sec.id }
      const b = boxFor(inst)
      place(b.hover, b.hoverLabel, sec, sectionName(sec.id))
    })
  }

  // ---------- picking ----------
  async function onPick(inst, e) {
    const sec = sectionAt(inst, e.clientX, e.clientY)
    if (!sec) return
    clearHover()
    await openSection(inst, sec.id)
  }

  function clearSelection() {
    if (selected) for (const b of boxes.values()) b.selected.hidden = true
    selected = null
  }

  const note = (text, error) => h('p', { class: `insp__note${error ? ' insp__note--error' : ''}`, role: error ? 'alert' : null }, text)

  async function openSection(inst, id) {
    clearSelection()
    selected = { inst, id, template: inst.frame.template }
    const b = boxFor(inst)
    const sec = inst.iframe.contentDocument.getElementById(id)
    if (sec) place(b.selected, b.selectedLabel, sec, sectionName(id))
    showInspector(note('Loading'))
    try {
      const info = await api(`section?template=${encodeURIComponent(inst.frame.template)}&id=${encodeURIComponent(id)}`)
      if (!selected || selected.id !== id) return
      renderSection(info)
    } catch (err) {
      showInspector(note(err.message, true))
    }
  }

  function refreshSelectedBox() {
    if (!selected || !selected.id) return
    const doc = selected.inst.iframe.contentDocument
    const sec = doc && doc.getElementById(selected.id)
    const b = boxFor(selected.inst)
    if (sec) place(b.selected, b.selectedLabel, sec, sectionName(selected.id))
    else b.selected.hidden = true
  }

  // ---------- inspector ----------
  function showInspector(...content) {
    inspector.hidden = false
    fill(inspector, ...content)
    ctx.onLayoutChange()
  }

  function closeInspector() {
    inspector.hidden = true
    inspector.replaceChildren()
    clearSelection()
    ctx.onLayoutChange()
  }

  function headerBar(title, subtitle, file, abs) {
    return h(
      'header',
      { class: 'insp__head' },
      h('div', {}, h('h2', {}, title), h('p', { class: 'insp__sub' }, subtitle, file ? ` · ${file}` : '')),
      h(
        'div',
        { class: 'insp__actions' },
        abs ? h('a', { class: 'mini', href: `vscode://file/${abs}`, 'data-tip': 'Open this file in VS Code' }, icon('code', 14), 'Open file') : null,
        button(null, closeInspector, { cls: 'mini mini--icon', icon: 'close', attrs: { 'aria-label': 'Close inspector', 'data-tip': 'Close', 'data-keys': 'Esc' } }),
      ),
    )
  }

  function section(label, meta, open, ...content) {
    return h(
      'ui-collapsible',
      { class: 'insp__details', 'default-open': open },
      h('ui-collapsible-trigger', {}, h('button', { class: 'insp__summary' }, h('span', {}, label), meta ? h('span', { class: 'insp__id' }, meta) : null)),
      h('ui-collapsible-panel', { class: 'insp__block', hidden: !open }, ...content),
    )
  }

  function renderSection(info, keepScroll = false) {
    const scroller = inspector.querySelector('.insp__body')
    const top = keepScroll && scroller ? scroller.scrollTop : 0
    if (!info.editable) {
      showInspector(headerBar('Section', 'Not editable here'), note(info.reason))
      return
    }
    const base = ['sections', info.key]
    const body = h('div', { class: 'insp__body' })
    body.append(switchField('Hide this section', info.disabled, (v) => save(info.file, [...base, 'disabled'], v ? true : null)))
    renderFields(body, info.settings, info.file, [...base, 'settings'], () => reload())
    if (info.blocks.length) {
      body.append(h('h3', { class: 'insp__group' }, `Blocks (${info.blocks.length})`))
      for (const block of info.blocks) {
        const bp = [...base, 'blocks', block.id]
        const inner = [switchField('Hidden', block.disabled, (v) => save(info.file, [...bp, 'disabled'], v ? true : null))]
        const holder = h('div')
        renderFields(holder, block.settings, info.file, [...bp, 'settings'], () => reload())
        if (!block.settings.some((s) => s.id)) holder.append(note('This block has no settings.'))
        body.append(section(block.name, block.id, false, inner, holder))
      }
    }
    showInspector(headerBar(info.name, info.type, info.file, info.abs), body, footer())
    body.scrollTop = top
  }

  async function reload() {
    if (!selected || selected.themeSettings) return
    try {
      renderSection(await api(`section?template=${encodeURIComponent(selected.template)}&id=${encodeURIComponent(selected.id)}`), true)
    } catch (err) {
      say(err.message, 'error')
    }
  }

  async function openThemeSettings() {
    clearSelection()
    selected = { themeSettings: true }
    showInspector(note('Loading'))
    try {
      renderThemeSettings(await api('theme-settings'))
    } catch (err) {
      showInspector(note(err.message, true))
    }
  }

  function renderThemeSettings(info, keepScroll = false) {
    const scroller = inspector.querySelector('.insp__body')
    const top = keepScroll && scroller ? scroller.scrollTop : 0
    const body = h('div', { class: 'insp__body' })
    if (!info.groups.length) body.append(note('This theme has no global settings.'))
    info.groups.forEach((g, n) => {
      const holder = h('div')
      renderFields(holder, g.settings, info.file, ['current'], async () => renderThemeSettings(await api('theme-settings'), true), true)
      body.append(section(g.name, null, n === 0, holder))
    })
    showInspector(headerBar('Theme settings', 'Applies to every page', info.file), body, footer())
    body.scrollTop = top
  }

  function footer() {
    return h('footer', { class: 'insp__foot' }, button('Undo', undo, { icon: 'undo', attrs: { 'data-tip': 'Undo the last edit', 'data-keys': '⌘Z' } }), h('span', { class: 'insp__hint' }, 'Changes save to your theme files as you type.'))
  }

  // ---------- fields ----------
  function switchField(label, value, onChange) {
    const sw = h('ui-switch', { 'default-checked': Boolean(value) }, h('ui-switch-thumb'))
    sw.addEventListener('checkedchange', (e) => onChange(e.detail.value))
    return h('ui-field', { class: 'fld fld--switch' }, sw, h('ui-field-label', {}, label))
  }

  function renderFields(parent, settings, file, base, refresh, isTheme) {
    for (const f of settings) {
      if (f.type === 'header') {
        parent.append(h('h3', { class: 'insp__group' }, f.content))
        continue
      }
      if (f.type === 'paragraph') {
        parent.append(note(f.content))
        continue
      }
      if (!f.id) continue
      parent.append(fieldRow(f, file, isTheme ? ['current', f.id] : [...base, f.id], refresh))
    }
  }

  function fieldRow(f, file, path, refresh) {
    const send = debounce((v) => save(file, path, v), 450)
    const now = (v) => save(file, path, v)
    const info = f.info ? h('ui-field-description', {}, f.info) : null
    const reset =
      f.isSet && f.default !== undefined
        ? button(
            'Reset',
            async () => {
              await save(file, path, null)
              refresh()
            },
            { cls: 'mini', attrs: { 'aria-label': `Reset ${f.label} to the default, ${f.default}` } },
          )
        : null
    const label = h(
      'div',
      { class: 'fld__head' },
      h('ui-field-label', {}, f.label),
      f.isSet ? h('span', { class: 'fld__set', 'data-tip': 'Set in the theme file' }, h('span', { class: 'sr-only' }, 'Set in the theme file')) : null,
      reset,
    )
    const field = (...control) => h('ui-field', { class: 'fld' }, label, ...control, info)

    switch (f.type) {
      case 'checkbox': {
        const sw = h('ui-switch', { 'default-checked': Boolean(f.value) }, h('ui-switch-thumb'))
        sw.addEventListener('checkedchange', (e) => now(e.detail.value))
        return h('ui-field', { class: 'fld fld--switch' }, sw, label, info)
      }
      case 'select':
      case 'radio': {
        const options = f.options || []
        const select = h(
          'ui-select',
          { 'default-value': f.value == null ? null : String(f.value), placeholder: 'Choose' },
          h('ui-select-trigger', {}, h('button', {}, h('ui-select-value'))),
          h(
            'ui-select-content',
            {},
            options.map((o) => h('ui-select-item', { value: String(o.value), label: o.label }, o.label, h('ui-select-item-indicator'))),
          ),
        )
        select.addEventListener('valuechange', (e) => {
          const picked = options.find((o) => String(o.value) === e.detail.value)
          now(picked ? picked.value : e.detail.value)
        })
        return field(select)
      }
      case 'range': {
        const slider = h(
          'ui-slider',
          { 'default-value': f.value ?? f.min, min: f.min, max: f.max, step: f.step || 1 },
          h('div', { class: 'fld__range' }, h('ui-slider-control', {}, h('ui-slider-track', {}, h('ui-slider-indicator'), h('ui-slider-thumb'))), h('span', { class: 'fld__out' }, h('ui-slider-value'), f.unit || '')),
        )
        slider.addEventListener('valuecommit', (e) => now(Number(e.detail.value)))
        return h('ui-field', { class: 'fld' }, label, slider, info)
      }
      case 'number': {
        const num = h(
          'ui-number-input',
          { 'default-value': f.value ?? null },
          h(
            'ui-number-input-group',
            {},
            h('ui-number-input-decrement', {}, h('button', { 'aria-label': `Decrease ${f.label}` })),
            h('ui-number-input-control', {}, h('input')),
            h('ui-number-input-increment', {}, h('button', { 'aria-label': `Increase ${f.label}` })),
          ),
        )
        num.addEventListener('valuechange', (e) => send(e.detail.value))
        return field(num)
      }
      case 'color':
      case 'color_background': {
        const text = h('input', { placeholder: 'No colour', spellcheck: 'false' })
        text.value = f.value ?? ''
        const swatch = h('input', { type: 'color', class: 'fld__swatch', 'aria-label': `${f.label} colour picker` })
        swatch.value = HEX.test(String(f.value)) ? f.value : '#000000'
        text.addEventListener('input', () => {
          if (HEX.test(text.value)) swatch.value = text.value
          send(text.value === '' ? null : text.value)
        })
        swatch.addEventListener('input', () => {
          text.value = swatch.value
          send(swatch.value)
        })
        return field(h('div', { class: 'fld__color' }, swatch, h('ui-input', {}, text)))
      }
      case 'textarea':
      case 'richtext':
      case 'inline_richtext':
      case 'liquid':
      case 'html': {
        const area = h('textarea', { rows: f.type === 'textarea' ? 3 : 5, class: f.type === 'textarea' ? null : 'is-code' })
        area.value = f.value ?? ''
        area.addEventListener('input', () => send(area.value))
        return field(h('ui-textarea', {}, area))
      }
      case 'image_picker':
      case 'video': {
        const input = h('input', { readonly: true })
        input.value = f.value ?? ''
        return h('ui-field', { class: 'fld' }, label, h('ui-input', {}, input), h('ui-field-description', {}, f.info || 'Choose images in the Shopify admin.'))
      }
      default: {
        const input = h('input', { placeholder: f.placeholder || '' })
        input.value = f.value ?? ''
        input.addEventListener('input', () => send(input.value))
        return field(h('ui-input', {}, input))
      }
    }
  }

  // ---------- saving ----------
  async function save(file, path, value) {
    try {
      const r = await api('edit', { method: 'POST', body: { file, path, value } })
      if (r.changed) {
        say(`Saved to ${file}`)
        refreshGit()
      }
      return r
    } catch (err) {
      say(err.message, 'error')
      return null
    }
  }

  async function undo() {
    try {
      const r = await api('undo', { method: 'POST', body: {} })
      say(`Undid the last change in ${r.file}`)
      refreshGit()
      if (selected && selected.themeSettings) renderThemeSettings(await api('theme-settings'), true)
      else if (selected) await reload()
    } catch (err) {
      say(err.message, 'error')
    }
  }

  // ---------- git ----------
  let gitState = null
  const syncDialog = $('#sync')
  const syncTrigger = $('#syncBtn button')

  async function refreshGit() {
    try {
      gitState = await api('git/status')
      const n = gitState.repo ? gitState.files.length : 0
      badge.textContent = n ? String(n) : ''
      syncTrigger.dataset.tip = gitState.repo ? `${gitState.branch}: ${n} changed file${n === 1 ? '' : 's'}` : 'This folder is not a git repository'
      if (syncDialog.api && syncDialog.api.isOpen() && !syncUi.busy) renderSync()
    } catch {}
  }
  const refreshGitSoon = debounce(refreshGit, 800)

  const freshSync = () => ({ diffFile: null, diff: '', picked: null, message: '', busy: false, error: '', confirmPush: false, note: '' })
  let syncUi = freshSync()

  async function openSync() {
    await refreshGit()
    syncUi = freshSync()
    renderSync()
    const dialog = await openDialog('sync')
    if (!dialog.dataset.wired) {
      dialog.dataset.wired = '1'
      dialog.addEventListener('openchange', (e) => {
        if (!e.detail.value) syncUi.confirmPush = false
      })
    }
  }

  async function runGit(label, route, body) {
    syncUi.busy = true
    syncUi.error = ''
    syncUi.note = ''
    try {
      gitState = await api(route, { method: 'POST', body: body || {} })
      syncUi.note = label
      syncUi.picked = null
      syncUi.message = ''
      syncUi.diffFile = null
      syncUi.confirmPush = false
    } catch (err) {
      syncUi.error = err.message
    }
    syncUi.busy = false
    badge.textContent = gitState && gitState.repo && gitState.files.length ? String(gitState.files.length) : ''
    renderSync()
  }

  async function showDiff(file) {
    syncUi.diffFile = file
    syncUi.diff = 'Loading'
    renderSync()
    try {
      syncUi.diff = (await api(`git/diff?file=${encodeURIComponent(file)}`)).diff || 'No changes to show.'
    } catch (err) {
      syncUi.diff = err.message
    }
    renderSync()
  }

  function renderSync() {
    const g = gitState
    const close = h('ui-dialog-close', {}, h('button', {}, 'Close'))
    if (!g || !g.repo) {
      fill(syncBody, h('ui-dialog-description', { class: 'dlg__note' }, 'This theme folder is not inside a git repository, so there is nothing to sync. Your edits are saved straight to the files.'), h('div', { class: 'dlg__row' }, h('span', { class: 'dlg__grow' }), close))
      return
    }
    const touched = new Set(g.touched || [])
    if (!syncUi.picked) syncUi.picked = new Set(g.files.filter((f) => touched.has(f.path)).map((f) => f.path))
    const picked = syncUi.picked
    const upstream = g.upstream || 'no upstream yet'

    const commitLabel = h('span', {}, picked.size ? `Commit ${picked.size}` : 'Commit')
    const commit = button(
      commitLabel,
      () => {
        if (!syncUi.message.trim()) {
          syncUi.error = 'Write a commit message first.'
          return renderSync()
        }
        return runGit(`Committed ${picked.size} file${picked.size === 1 ? '' : 's'}.`, 'git/commit', { files: [...picked], message: syncUi.message })
      },
      { variant: 'solid', disabled: !picked.size, icon: 'commit' },
    )
    const updateCommit = () => {
      commitLabel.textContent = picked.size ? `Commit ${picked.size}` : 'Commit'
      commit.disabled = picked.size === 0
    }

    const list = h(
      'ul',
      { class: 'sync__files', 'aria-label': 'Changed files' },
      g.files.length
        ? g.files.map((f) => {
            const box = h('ui-checkbox', { 'default-checked': picked.has(f.path) }, h('ui-checkbox-indicator'))
            box.addEventListener('checkedchange', (e) => {
              if (e.detail.value) picked.add(f.path)
              else picked.delete(f.path)
              updateCommit()
            })
            return h(
              'li',
              {},
              h('label', { class: 'sync__file' }, box, h('span', { class: 'sync__st' }, f.status), h('span', { class: 'sync__path' }, f.path), touched.has(f.path) ? h('span', { class: 'sync__mine' }, 'edited here') : null),
              button('Diff', () => showDiff(f.path), { cls: 'mini', icon: 'diff', attrs: { 'aria-label': `Show the diff of ${f.path}` } }),
            )
          })
        : h('li', { class: 'insp__note' }, 'No changes. The theme folder matches the last commit.'),
    )

    const message = h('input', { placeholder: 'What changed' })
    message.value = syncUi.message
    message.addEventListener('input', () => (syncUi.message = message.value))

    const pushLabel = syncUi.confirmPush ? `Confirm push to ${g.upstream || 'origin'}` : g.ahead ? `Push ${g.ahead} commit${g.ahead === 1 ? '' : 's'}` : 'Push'
    const push = button(
      pushLabel,
      () => {
        if (!syncUi.confirmPush) {
          syncUi.confirmPush = true
          return renderSync()
        }
        return runGit('Pushed.', 'git/push')
      },
      { variant: syncUi.confirmPush ? 'destructive' : undefined, disabled: !g.ahead && Boolean(g.upstream), icon: 'push' },
    )
    const pull = button(g.behind ? `Pull ${g.behind}` : 'Pull', () => runGit('Pulled the latest changes.', 'git/pull'), { icon: 'pull' })

    fill(
      syncBody,
      h('ui-dialog-description', { class: 'sync__branch' }, h('strong', {}, g.branch), ` → ${upstream}`, g.ahead ? ` · ${g.ahead} ahead` : '', g.behind ? ` · ${g.behind} behind` : ''),
      list,
      syncUi.diffFile ? h('pre', { class: 'sync__diff', tabindex: '0', 'aria-label': `Diff of ${syncUi.diffFile}` }, syncUi.diff) : null,
      h('ui-field', { class: 'fld' }, h('ui-field-label', {}, 'Commit message'), h('ui-input', {}, message)),
      h('div', { class: 'dlg__row' }, commit, push, pull, h('span', { class: 'dlg__grow' }), close),
      syncUi.error ? note(syncUi.error, true) : null,
      syncUi.note ? h('p', { class: 'insp__note', role: 'status' }, syncUi.note) : null,
    )
  }

  // ---------- mode ----------
  async function setOn(next) {
    on = next
    document.body.classList.toggle('is-editing', on)
    const t = await ready(editToggle)
    if (t.pressed !== on) t.pressed = on
    if (!on) {
      clearHover()
      closeInspector()
    }
  }

  editToggle.addEventListener('pressedchange', (e) => setOn(e.detail.value))
  $('#themeBtn button').addEventListener('click', () => {
    setOn(true)
    openThemeSettings()
  })
  syncTrigger.addEventListener('click', openSync)
  document.addEventListener('keydown', (e) => {
    if (ownsKeys(e.target)) return
    if (e.metaKey || e.ctrlKey || e.altKey) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey && on) {
        e.preventDefault()
        undo()
      }
      return
    }
    if (e.key === 'e') setOn(!on)
    if (e.key === 'Escape' && on && selected) closeInspector()
  })
  document.addEventListener('tc:frameload', (e) => {
    if (selected && selected.inst === e.detail) refreshSelectedBox()
    refreshGitSoon()
  })

  for (const el of document.querySelectorAll('[data-edit]')) el.hidden = false
  refreshGit()

  return {
    get on() {
      return on
    },
    get inspectorOpen() {
      return !inspector.hidden
    },
    hover: onHover,
    leave: clearHover,
    pick: onPick,
  }
}
