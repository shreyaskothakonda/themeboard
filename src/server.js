import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { discoverFrames } from './discover.js'
import { lockVh, lockVhInHtml } from './vh.js'
import { EMULATE_SCRIPT } from './emulate.js'
import { createApi } from './api.js'

const VIEWER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'viewer')
const MOUNT = '/__canvas'
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}

/** GET a path from the dev server directly (not through the proxy). Resolves to the body text. */
export function fetchFrom(target, pathname) {
  const t = new URL(target)
  const client = t.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = client.request(
      {
        hostname: t.hostname,
        port: t.port || (t.protocol === 'https:' ? 443 : 80),
        path: pathname,
        headers: { host: t.host, 'accept-encoding': 'identity', accept: '*/*' },
        timeout: 15000,
      },
      (res) => {
        if (res.statusCode >= 400) {
          res.resume()
          return reject(new Error(`${pathname} returned ${res.statusCode}`))
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      },
    )
    req.on('timeout', () => req.destroy(new Error(`${pathname} timed out`)))
    req.on('error', reject)
    req.end()
  })
}

/** Status code for a path, without following redirects. */
export function statusFrom(target, pathname) {
  const t = new URL(target)
  const client = t.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = client.request(
      {
        hostname: t.hostname,
        port: t.port || (t.protocol === 'https:' ? 443 : 80),
        path: pathname,
        headers: { host: t.host, 'accept-encoding': 'identity' },
        timeout: 15000,
      },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
    req.on('timeout', () => req.destroy(new Error(`${pathname} timed out`)))
    req.on('error', reject)
    req.end()
  })
}

export async function isReachable(target) {
  try {
    await fetchFrom(target, '/')
    return true
  } catch (err) {
    // A 4xx or 5xx still means something is listening.
    return /returned \d+/.test(err.message)
  }
}

const HOT_RELOAD_TAG = /<script\b[^>]*theme-hot-reload[^>]*>\s*<\/script>/gi

function stripFrameAncestors(csp) {
  return String(csp)
    .split(';')
    .filter((d) => !/^\s*frame-ancestors\b/i.test(d))
    .join(';')
}

function decoder(encoding) {
  if (encoding === 'gzip') return zlib.createGunzip()
  if (encoding === 'br') return zlib.createBrotliDecompress()
  if (encoding === 'deflate') return zlib.createInflate()
  return null
}

/**
 * Reverse proxy to the dev server that lets pages be framed and removes the
 * per-page hot reload client. Each page would open its own EventSource, and
 * browsers cap connections per origin, so the canvas runs one hot reload
 * connection itself and reloads frames from there.
 */
function makeProxy(target) {
  const t = new URL(target)
  const client = t.protocol === 'https:' ? https : http
  const upstream = t.origin

  return function proxy(req, res) {
    const self = `http://${req.headers.host}`
    const headers = { ...req.headers, host: t.host }
    const accept = req.headers.accept || ''
    if (accept.includes('text/html') || accept.includes('text/css')) headers['accept-encoding'] = 'identity'
    if (headers.origin) headers.origin = upstream
    if (headers.referer) headers.referer = headers.referer.split(self).join(upstream)

    const preq = client.request(
      {
        hostname: t.hostname,
        port: t.port || (t.protocol === 'https:' ? 443 : 80),
        path: req.url,
        method: req.method,
        headers,
      },
      (pres) => {
        const h = { ...pres.headers }
        delete h['x-frame-options']
        if (h['content-security-policy']) h['content-security-policy'] = stripFrameAncestors(h['content-security-policy'])
        if (h.location) h.location = h.location.split(upstream).join('')

        const type = String(h['content-type'] || '')
        const isHtml = type.includes('text/html')
        const isCss = type.includes('text/css')
        if (!isHtml && !isCss) {
          res.writeHead(pres.statusCode, h)
          pres.pipe(res)
          return
        }

        const dec = decoder(h['content-encoding'])
        const source = dec ? pres.pipe(dec) : pres
        delete h['content-encoding']
        const chunks = []
        source.on('data', (c) => chunks.push(c))
        source.on('error', () => res.destroy())
        source.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const body = Buffer.from(
            isCss
              ? lockVh(text)
              : lockVhInHtml(text)
                  .replace(HOT_RELOAD_TAG, '')
                  .replace(/<head[^>]*>/i, (m) => `${m}<meta name="themeboard-status" content="${pres.statusCode}">${EMULATE_SCRIPT}`)
                  .split(upstream)
                  .join(self),
          )
          h['content-length'] = body.length
          delete h['transfer-encoding']
          res.writeHead(pres.statusCode, h)
          res.end(body)
        })
      },
    )
    preq.on('error', (err) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`themeboard could not reach the dev server at ${upstream}.\n${err.message}\n`)
    })
    // Stop the upstream request if the browser goes away (a frame is closed, the
    // hot reload stream drops). req 'close' fires once the request body is read,
    // so watch the response instead.
    res.on('close', () => {
      if (!res.writableEnded) preq.destroy()
    })
    req.pipe(preq)
  }
}

async function serveViewer(pathname, res) {
  const rel = pathname === MOUNT || pathname === `${MOUNT}/` ? 'index.html' : pathname.slice(MOUNT.length + 1)
  const file = path.normalize(path.join(VIEWER_DIR, rel))
  if (!file.startsWith(VIEWER_DIR + path.sep)) {
    res.writeHead(403).end()
    return
  }
  try {
    const body = await readFile(file)
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    })
    res.end(body)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
  }
}

export async function startCanvas({ target, port, themeDir, edit = false }) {
  const proxy = makeProxy(target)
  const fetchText = (p) => fetchFrom(target, p)
  const fetchStatus = (p) => statusFrom(target, p)
  const api = createApi({ themeDir, edit })

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const { pathname } = url
    if (await api(req, res, url)) return
    if (pathname === `${MOUNT}/api/frames`) {
      try {
        const { frames, skipped, components } = await discoverFrames({ themeDir, fetchText, fetchStatus })
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ theme: path.basename(path.resolve(themeDir)), target, frames, skipped, components, edit }))
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: err.message }))
      }
      return
    }
    if (pathname === MOUNT || pathname.startsWith(`${MOUNT}/`)) return serveViewer(pathname, res)
    proxy(req, res)
  })
  server.requestTimeout = 0
  server.timeout = 0

  const listen = (p) =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(p, '127.0.0.1', () => {
        server.off('error', reject)
        resolve(server.address().port)
      })
    })

  let actual
  for (let p = port; p < port + 10; p++) {
    try {
      actual = await listen(p)
      break
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err
    }
  }
  if (!actual) throw new Error(`Ports ${port} to ${port + 9} are busy. Pass --port.`)
  return { server, url: `http://127.0.0.1:${actual}${MOUNT}/`, port: actual }
}
