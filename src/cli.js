export const HELP = `themeboard: every page of your Shopify theme on one live canvas

Usage
  themeboard [options] [-- shopify theme dev options]

Run it inside a theme folder. It finds your templates, looks up real products,
collections and pages from the store, and shows them side by side.

Options
  --store <domain>   Start shopify theme dev for this store, then show the canvas
  --dev              Start shopify theme dev (store comes from shopify.theme.toml)
  --target <url>     Dev server to show (default http://127.0.0.1:9292)
  --dev-port <n>     Port for the shopify theme dev it starts (default 9292)
  --port <n>         Port for the canvas (default 9300)
  --dir <path>       Theme folder (default: current folder)
  --open             Open the canvas in your browser
  --edit             Turn on visual editing and git commits (see Security in the README)
  -v, --version      Print the version
  -h, --help         Show this help

Examples
  themeboard                         Show a dev server you already started
  themeboard --store my-shop.myshopify.com --open
  themeboard --edit                  Edit section settings from the canvas
  themeboard --dev -- --theme 1234   Pass extra options to shopify theme dev

Add a themeboard.json to the theme folder to add or hide frames:
  { "exclude": ["page.city"], "frames": [{ "label": "Gift cards", "path": "/products/gift-card" }] }
`

export function parseArgs(argv) {
  const opts = {
    target: null,
    port: 9300,
    devPort: 9292,
    dir: process.cwd(),
    store: null,
    dev: false,
    open: false,
    edit: false,
    help: false,
    version: false,
    passthrough: [],
  }
  const rest = [...argv]
  while (rest.length) {
    const a = rest.shift()
    if (a === '--') {
      opts.passthrough = rest.splice(0)
      break
    }
    const take = () => {
      const v = rest.shift()
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`)
      return v
    }
    const num = () => {
      const n = Number(take())
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${a} needs a port number`)
      return n
    }
    switch (a) {
      case '-h':
      case '--help':
        opts.help = true
        break
      case '-v':
      case '--version':
        opts.version = true
        break
      case '--open':
        opts.open = true
        break
      case '--edit':
        opts.edit = true
        break
      case '--dev':
        opts.dev = true
        break
      case '--store':
        opts.store = take()
        opts.dev = true
        break
      case '--target':
        opts.target = take()
        break
      case '--port':
        opts.port = num()
        break
      case '--dev-port':
        opts.devPort = num()
        break
      case '--dir':
        opts.dir = take()
        break
      default:
        throw new Error(`Unknown option ${a}. Run themeboard --help.`)
    }
  }
  if (!opts.target) opts.target = `http://127.0.0.1:${opts.devPort}`
  return opts
}
