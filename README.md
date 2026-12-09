# themeboard

See every page of a Shopify theme at once, live, on a pan and zoom canvas. Desktop, tablet and mobile side by side, like a design tool, but it is your real theme rendering real store data.

It wraps `shopify theme dev`. Save a file and every frame updates.

```bash
cd my-theme
npx @octagramlabs/themeboard --store my-shop.myshopify.com --open
```

Or install it once and use the `themeboard` command:

```bash
npm install -g @octagramlabs/themeboard
```

## What you get

- One canvas with a frame for every template in your theme: home, collection list, collection, product, cart, search, pages, blog, and any alternate templates such as `page.about` or `product.gift`.
- Real URLs. It reads your store's sitemap to find an actual product, collection, page and blog for each template, so frames are never empty placeholders.
- Desktop (1440), tablet (820) and mobile (390) of every page, in any combination. Every frame is as tall as its page and follows it as images and fonts load.
- Live updates. CSS changes swap in place without reloading a frame. Anything else reloads the frames, keeping scroll position.
- Product and article frames have a dropdown in their title bar. Pick any product or blog article in your store and every device of that frame switches to it. The choice is remembered per theme.
- Click a frame to use it: scroll, open menus, add to cart. Press Esc to go back to the canvas.
- Drawers and pop-ups, such as the cart drawer, search modal and menu drawer, shown open in frames of their own. You pick which ones (see [Components](#components)).
- A page list that jumps to a template, and a "Not shown" list that says why a template was left out.

## Requirements

- Node 18 or newer
- [Shopify CLI](https://shopify.dev/docs/api/shopify-cli) 3 or newer, signed in to the store
- Run it inside a theme folder (one with a `templates/` directory)

## Use

Start the dev server and the canvas together:

```bash
themeboard --store my-shop.myshopify.com
```

Or use a dev server you already started in another terminal:

```bash
shopify theme dev          # terminal 1
themeboard               # terminal 2
```

Then open the canvas URL it prints (default `http://127.0.0.1:9300/__canvas/`).

| Option | What it does |
| --- | --- |
| `--store <domain>` | Start `shopify theme dev` for this store first |
| `--dev` | Start `shopify theme dev` using the store from `shopify.theme.toml` |
| `--target <url>` | Dev server to show (default `http://127.0.0.1:9292`) |
| `--dev-port <n>` | Port for the dev server it starts (default 9292) |
| `--port <n>` | Port for the canvas (default 9300) |
| `--dir <path>` | Theme folder (default: current folder) |
| `--open` | Open the canvas in your browser |
| `--edit` | Turn on visual editing and git commits (off by default, see [Security](#security)) |
| `-- <args>` | Everything after `--` goes to `shopify theme dev` |

## Edit visually

Start with `--edit`:

```bash
themeboard --edit
```

Then press **E** (or click Edit) and click a section in any frame. An inspector opens with that section's settings, built from the section's own `{% schema %}`, with your theme's labels. Change a value and it is written to the theme file straight away. `shopify theme dev` picks the file up and every frame updates.

- **Theme** edits global settings in `config/settings_data.json`.
- **Undo** (Cmd or Ctrl + Z) reverses edits in order, even after later changes to the same file.
- **Sync** lists changed files, shows diffs, and commits the ones you pick with plain git. Push from your terminal with `git push`: the canvas never pushes or pulls.
- **Open file** jumps to the section's JSON in VS Code.

How it stays safe:

- Edits change only the bytes of the value you touched. Hand formatting, key order and the rest of the file are kept, and each edit is checked before it is saved.
- Edits only reach files inside the theme folder, and the API turns away other web sites and other hosts.
- Without `--edit` the editing API is off entirely.

Not supported yet: adding, removing or reordering sections and blocks, picking images, and sections that are included statically with `{% section %}` (no `shopify-section-` wrapper in the page).

## Moving around

| Key | Action |
| --- | --- |
| Scroll or drag the background | Pan |
| Ctrl or Cmd + scroll, or pinch | Zoom at the pointer |
| Click a frame | Use that page |
| Esc | Let go of the frame |
| F or Shift 1 | Fit everything |
| Shift 2 | Zoom to the selected frame |
| Shift 0 | Zoom to 100% |
| 1, 2, 3 | Show or hide desktop, tablet, mobile |
| R | Reload every frame |
| P | Show or hide the page list |
| E | Edit mode on or off |
| ? | Show these shortcuts |

Your view and breakpoints are remembered per theme.

## Components

As pages load, themeboard looks in them for drawers, modals and pop-ups that a button opens: a cart drawer, search modal, menu drawer, filters drawer and the like. They are listed under **Components** in the page list, unchecked. Check one and it gets a frame in a Components row, one screen tall, at every breakpoint you show. The frame loads the page the component was found on, waits for it to settle, and presses the same button a visitor would, so the theme's own code fills it.

- A component the theme only shows at some widths, such as a phone menu drawer, says so in its desktop frame instead of showing a blank page.
- If pressing the button does not open it (some themes listen on the whole page), themeboard opens the `<dialog>`, `<details>` or popover directly.
- Your choices are remembered per theme. The cart drawer shows the cart of the dev server session, which is empty until you add something to it in a frame.

themeboard finds a component when it is a `<dialog>`, an element with `role="dialog"` or `aria-modal`, a popover, or a `<details>` drawer, and something on the page opens it: a button with `aria-controls`, `popovertarget` or `commandfor` that names it, a Horizon style `on:click="#id/..."`, a `data-*-open` attribute that matches its name, or the theme's cart, search or menu link in the header. For anything it misses, add it to `themeboard.json`:

```json
{
  "components": [
    { "label": "Newsletter", "path": "/", "click": "[data-newsletter-open]" },
    { "label": "Size guide", "path": "/products/classic-tee", "click": ".size-guide-button" }
  ]
}
```

`path` is the page to open it on (default `/`) and `click` is a CSS selector for the element to press.

## Choose what is shown

Add `themeboard.json` to the theme folder:

```json
{
  "exclude": ["page.city", "blog"],
  "frames": [
    { "label": "Gift card product", "path": "/products/gift-card", "group": "Shop" }
  ]
}
```

`group` is one of `Home`, `Shop`, `Content`, `Account`, `Utility`.

## How it works

`shopify theme dev` refuses to be framed (`X-Frame-Options: DENY`), and its hot reload client opens one connection per page. Browsers allow about six connections to one origin, so a dozen frames would stall.

themeboard runs a small local proxy in front of the dev server. The proxy:

1. removes the frame blockers so pages can sit in iframes,
2. removes the per-page hot reload client,
3. opens one hot reload connection itself and reloads or restyles the frames when files change,
4. loads frames two at a time, nearest first, so the dev server is not hit with every page at once,
5. makes each page see the device rather than a tall iframe (below).

### What each frame emulates

A frame is as wide as the device but as tall as the whole page, so without help a page would see a 390 by 9,000 pixel window with a mouse. A small script at the top of every page makes it see the device instead:

- **Screen height.** `vh` units, `innerHeight`, `visualViewport.height`, `document.documentElement.clientHeight` and `screen` report one screen of the device (844 mobile, 1180 tablet, 900 desktop), so a hero set to `100vh` stays one screen tall.
- **Media queries.** In stylesheets, `media` attributes and `matchMedia`, height, orientation and aspect-ratio queries are answered for the device screen. On tablet and mobile, `hover` is `none` and `pointer` is `coarse`, so hover-only styles behave as on a phone. Width queries are left to the browser: the frame already has the device's width.
- **Touch.** Tablet and mobile report touch points, `ontouchstart`, and an iPad or iPhone Safari user agent.
- **Fixed elements.** A sticky add-to-cart bar, cookie banner or open drawer sits on the first screen, where a visitor sees it, not at the bottom of a 9,000 pixel page.
- **Scroll reveals.** After a page loads, its frame walks a pretend scroll position down the page and back to the top, so animations that wait for a section to scroll into view (GSAP ScrollTrigger and similar) and lazy loaders run, as they would for a reader.
- **Scrollbars** are hidden, as on phones and on macOS, so they don't take 15 pixels off the page's width.

Not emulated: pixel density (images load at the canvas's own density), safe-area insets, and browser chrome such as the iOS address bar.

The canvas interface uses [ui-sdk](https://ui-sdk.dev) web components, loaded from `ui-sdk.dev` when the canvas opens, so the canvas needs network access to that site. There is nothing to install.

themeboard writes to your theme only when you edit in the canvas, which needs `--edit`.

## Security

The store pages in the frames are served from the same local address as the canvas, so the canvas can measure them and let you click sections to edit. That also means any script on those pages, including third-party app scripts on your storefront, can do what the canvas does.

- **Without `--edit`** (the default) there is nothing for such a script to reach: the editing and git API is off.
- **With `--edit`**, a script on a store page could change files inside your theme folder or commit them. It cannot touch files outside the theme folder, and it cannot push: the canvas has no push or pull, so nothing leaves your machine until you run `git push` yourself. Check `git status` or the Sync dialog before you push.

Use `--edit` with themes and storefront apps you trust, and leave it off when you only want to look.

## Limits

- **Pages that size themselves from the screen height** (a hero that fills the screen) stay one device-screen tall, as they would on a real device. Frames stop growing at 9,000px.
- **New customer accounts.** If your store uses them, `/account/login` leaves your theme, so the login and register templates are listed under "Not shown".
- **Templates that need data.** Order, address, gift card, password and email-link templates have no stable URL, so they are not shown. Add them with `themeboard.json` if you have one.
- **Theme behaviour on first visit.** Pop-ups such as a cookie banner or city picker appear in each frame, because every frame is a fresh visit to the page.
- **Browsers.** Checked in Chromium. Other browsers should work but are untested.

## Development

```bash
npm test
```

## License

MIT
