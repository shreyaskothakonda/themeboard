import { applyEdit, describeSection, describeThemeSettings, undoDepth, undoEdit, EditError } from './editor.js'
import { gitCommit, gitDiff, gitPull, gitPush, gitStatus, GitError } from './git.js'

const MOUNT = '/__canvas/api/'
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/

class HttpError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError('Request too large', 413))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpError('Body must be JSON', 400))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Only the canvas page itself may call these routes. A web page on another
 * origin cannot send the custom header without a preflight we never answer, and
 * the Host check stops DNS rebinding from reaching the theme folder.
 */
function guard(req) {
  if (!LOCAL_HOST.test(req.headers.host || '')) throw new HttpError('Unexpected host', 403)
  if (req.method !== 'GET') {
    if (req.headers['x-themeboard'] !== '1') throw new HttpError('Missing x-themeboard header', 403)
    const origin = req.headers.origin
    if (origin && origin !== `http://${req.headers.host}`) throw new HttpError('Cross-origin request refused', 403)
  }
}

export function createApi({ themeDir, readOnly }) {
  const touched = new Set()

  const routes = {
    'GET section': async (url) => {
      const template = url.searchParams.get('template')
      const id = url.searchParams.get('id')
      if (!template || !id || /[\\/]|\.\./.test(template)) throw new HttpError('template and id are required', 400)
      return describeSection(themeDir, template, id)
    },
    'GET theme-settings': () => describeThemeSettings(themeDir),
    'POST edit': async (url, body) => {
      if (readOnly) throw new HttpError('themeboard is running read-only', 403)
      const result = await applyEdit(themeDir, body)
      if (result.changed) touched.add(result.file)
      return { ...result, undoDepth: undoDepth() }
    },
    'POST undo': async () => {
      if (readOnly) throw new HttpError('themeboard is running read-only', 403)
      const result = await undoEdit(themeDir)
      return { ...result, undoDepth: undoDepth() }
    },
    'GET git/status': async () => ({ ...(await gitStatus(themeDir)), touched: [...touched] }),
    'GET git/diff': (url) => gitDiff(themeDir, url.searchParams.get('file')).then((diff) => ({ diff })),
    'POST git/commit': async (url, body) => {
      if (readOnly) throw new HttpError('themeboard is running read-only', 403)
      const status = await gitCommit(themeDir, body)
      for (const f of body.files) touched.delete(f)
      return { ...status, touched: [...touched] }
    },
    'POST git/push': async () => {
      if (readOnly) throw new HttpError('themeboard is running read-only', 403)
      return { ...(await gitPush(themeDir)), touched: [...touched] }
    },
    'POST git/pull': async () => {
      if (readOnly) throw new HttpError('themeboard is running read-only', 403)
      return { ...(await gitPull(themeDir)), touched: [...touched] }
    },
  }

  /** Returns true when the request was an API route (and has been answered). */
  return async function handle(req, res, url) {
    if (!url.pathname.startsWith(MOUNT)) return false
    const name = url.pathname.slice(MOUNT.length)
    if (name === 'frames') return false
    try {
      guard(req)
      const route = routes[`${req.method} ${name}`]
      if (!route) throw new HttpError('Unknown route', 404)
      const body = req.method === 'POST' ? await readBody(req) : undefined
      send(res, 200, await route(url, body))
    } catch (err) {
      const known = err instanceof HttpError || err instanceof EditError || err instanceof GitError
      send(res, known ? err.status || 400 : 500, { error: err.message })
    }
    return true
  }
}
