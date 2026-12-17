# Contract: the one-line embed

```html
<script src="https://<url-id>.lambda-url.us-east-1.on.aws/widget.js" defer></script>
```

The script finds its own `src` (`document.currentScript`) and uses that origin for `/chat`, so no other
setting is needed. Optional attributes on the same tag (all override the owner's profile settings for this
page only):

| Attribute | Example | Default |
|---|---|---|
| `data-accent` | `#7c3aed` | profile `accent`, else `#2563eb` |
| `data-position` | `left` | `right` |
| `data-title` | `Ask Sam` | profile `title`, else `Ask <owner name>` |
| `data-open` | `true` | `false` (start closed) |

Guarantees:
- Adds exactly one element (`<div data-portfolio-agent>`) at the end of `<body>`; everything else lives in its
  shadow root. No global variables except `window.__portfolioAgentLoaded` (prevents double init).
- Never reads or writes the host page's cookies or localStorage; uses `sessionStorage` key
  `portfolio-agent:<origin-of-script>`.
- Keyboard: launcher is a `<button>`; panel `role="dialog"`; Escape closes and returns focus to the launcher;
  message log `role="log"` with `aria-live="polite"`.
- Works with a host CSP that allows the function URL host in `script-src` and `connect-src`.
- Works on pages loaded over `https://` from an allowed origin. Opening the page as `file://` is not supported
  (no `Origin` the stack can allow).
