#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { HELP, parseArgs } from '../src/cli.js'
import { isReachable, startCanvas } from '../src/server.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const say = (msg) => console.log(msg)
const die = (msg) => {
  console.error(msg)
  process.exit(1)
}

let opts
try {
  opts = parseArgs(process.argv.slice(2))
} catch (err) {
  die(err.message)
}
if (opts.help) {
  say(HELP)
  process.exit(0)
}
if (opts.version) {
  say(pkg.version)
  process.exit(0)
}

const themeDir = path.resolve(opts.dir)
let child = null

if (opts.dev) {
  const args = ['theme', 'dev', '--port', String(opts.devPort)]
  if (opts.store) args.push('--store', opts.store)
  args.push(...opts.passthrough)
  say(`Starting shopify ${args.join(' ')}`)
  child = spawn('shopify', args, { cwd: themeDir, stdio: 'inherit' })
  child.on('error', (err) =>
    die(err.code === 'ENOENT' ? 'Shopify CLI not found. Install it with: npm i -g @shopify/cli' : err.message),
  )
  child.on('exit', (code) => process.exit(code ?? 0))
  const stop = () => child && child.kill('SIGINT')
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  const deadline = Date.now() + 180_000
  while (!(await isReachable(opts.target))) {
    if (Date.now() > deadline) die(`The dev server did not come up at ${opts.target} within 3 minutes.`)
    await new Promise((r) => setTimeout(r, 1000))
  }
} else if (!(await isReachable(opts.target))) {
  die(
    `No dev server at ${opts.target}.\n` +
      `Start one in another terminal with: shopify theme dev\n` +
      `or let themeboard start it: themeboard --store your-store.myshopify.com`,
  )
}

try {
  const { url } = await startCanvas({ target: opts.target, port: opts.port, themeDir, edit: opts.edit })
  say(`\nthemeboard ${pkg.version}`)
  say(`  Canvas   ${url}`)
  say(`  Theme    ${themeDir}`)
  say(`  Source   ${opts.target}`)
  say(opts.edit ? '  Editing  on: any script on the store pages could also edit theme files\n' : '  Editing  off (start with --edit to turn it on)\n')
  if (opts.open) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref()
  }
} catch (err) {
  die(err.message)
}
