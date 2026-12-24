# Agent notes

## ui-sdk

The viewer (`viewer/`) is built from ui-sdk web components, loaded with no build step from a pinned version (`https://ui-sdk.dev/web@0.1.0-beta.25.js` and `.css`) in `viewer/index.html`. Bump the version in both URLs together.

The look lives in `viewer/tokens.css`: `--tb-*` custom properties for the canvas and chrome, mapped onto ui-sdk's `--ui-*` tokens so the components follow along. Change colors, type and spacing there, not in `canvas.css`. Keep every control a ui-sdk component.

Before using ui-sdk, follow the ui-sdk skill if it's installed, and read https://ui-sdk.dev/web.md.

## Look

The viewer is made of white rounded tiles with 2px grey gutters, set in Inter Tight. Black is the main action, and red only means selected or editing. Each group of pages has one colour (`--tb-home`, `--tb-shop` and so on), used on its frame headers and its icons in the page list. The look follows a Webflow template Shreyas supplied, so do not copy that template's logo, images or text into this repo.
