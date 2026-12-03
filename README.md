# bb-plugin-opencode-usage

See the OpenCode Go subscription's 5-hour, weekly, and monthly usage limits
inside BB. The numbers come from OpenCode's own usage endpoint, so they match
the OpenCode Console and the opencode-go provider.

- `server.ts` — reads `https://opencode.ai/inference/go/v1/usage`, resolving a
  credential from the plugin's optional API-key setting,
  `OPENCODE_API_KEY`, or (when explicitly enabled) the generic OpenCode CLI
  account sign-in. Exposes an RPC method, a `bb opencode-usage` CLI command,
  and an `opencode_go_usage` agent tool.
- `app.tsx` — an **OpenCode usage** page with the meters and all display
  preferences, a context-window-style ring beside the composer's own context
  button that shows its percentage and opens a popover on hover or click, and
  a settings section beside the API-key fields. The popover has a quick
  Tightest / 5h / Week / Month selector and an **Open details** link.
- `skills/opencode-usage/SKILL.md` — tells agents when and how to check the
  limits. BB imports it into agent threads automatically.
- `PLUGIN_OVERVIEW.md` — the store listing text: a longer version of
  `bb.description` that the plugin detail page shows under it. See
  [Store listing](#store-listing).

Try it: install the plugin, open **OpenCode usage** from the sidebar rail, and
use the **Display** section to configure the composer ring. Run
`bb opencode-usage` in a terminal for the same numbers.

## UI components

`components/ui/` is vendored source you own (the shadcn model): edit the
files freely — they never update out from under you. Add more from the BB
component registry (the full shadcn set, version-matched to your BB install
via the pinned ref in `components.json`):

```
npx shadcn add @bb/select @bb/table
```

Run `npm install` once before `bb plugin build` — the vendored components'
npm deps bundle into your dist. React, and BB-shimmed packages like the
radix portal primitives and `sonner` (`import { toast } from "sonner"`
reaches BB's own toaster), are provided by the BB app at runtime and never
bundled. Every shimmed package is declared in `devDependencies` at the
host's version so those imports typecheck; keep them there (never in
`dependencies`, which would bundle a second copy), and `bb plugin types`
repins declared packages alongside the SDK; unused packages may be removed. Ship `dist/` (npm tarball or committed for
git installs) so people installing your plugin never need npm.

## Manifest

`package.json` is the plugin manifest. Notable fields:

- `bb.server` — backend entry (required).
- `bb.app` — frontend entry. Delete it, `app.tsx`, `components/`,
  `hooks/`, and `lib/` for a headless plugin.
- `bb.skills` — skill roots; omitted here, so BB reads `skills/`. Each
  directory with a `SKILL.md` is one skill, named after the directory.
- `bb.name` and `bb.description` — required human-facing identity.
- `bb.branding` — required; declare `icon` as a BB icon name or a
  plugin-relative compact SVG, or declare `logo.light` (with optional
  `logo.dark`). Logo assets must be relative `.svg`, `.png`, or
  `.webp` files.
- `engines.bb` — supported bb app version range.
- `engines.bbPluginSdk` — the lowest plugin SDK you need (scaffold:
  `>=0.6.157`). BB reads this as a floor, not a ceiling: a later
  SDK in the same major still loads your plugin.
- `dependencies` — every package your source imports that BB does not provide.
  `bb plugin build` inlines them into `dist/`, and git installs resolve this
  list alone, so a build-required package here rather than in
  `devDependencies` is what keeps your plugin installable. `devDependencies`
  is for types and tooling only (BB shims React, the portal primitives, and
  `@get-bb/plugin-sdk` at runtime — never bundle them).

Run `bb plugin build` before publishing git/npm installs. It writes
`dist/server.js` + `server.meta.json` and `app.js` / `app.css` /
`app.meta.json`. Each `*.meta.json` stamps SDK major/version,
`artifactFormatVersion`, `pluginId`, `pluginVersion`, and
`builtWith` so managed installs can verify the artifacts. `app.meta.json`
also lists `runtimeSlots`, the shimmed host modules the bundle imports.

## Store listing

Two texts describe the plugin in the store. `bb.description` in package.json
is the one-sentence hook on every browse card and the lead paragraph on the
detail page; keep it under about 140 characters. `PLUGIN_OVERVIEW.md` is the
same claim at length, shown in an Overview section under that paragraph.
Rewrite the scaffold's copy for your plugin, and update it whenever
`bb.description` changes, so the two never disagree.

The submission to the public BB Community marketplace requires the file. Keep
it under 4000 characters (aim for 700 to 1800) and use headings, paragraphs,
emphasis, code, blockquotes, lists, thematic breaks, and absolute https links
only — raw HTML, images, tables, footnotes, and task lists are rejected. Do
not open with a `#` title or repeat `bb.description` verbatim; the page
shows both directly above.

## Install

From this directory (`bb plugin new` already ran the install; a fresh clone
needs it):

```
npm install
bb plugin install .
```

After editing sources, reload:

```
bb plugin reload opencode-usage
```

Or let `bb plugin dev` rebuild and reload on every save.

## Configure

```
bb plugin config opencode-usage
bb plugin config opencode-usage set composerWidget false
bb plugin config opencode-usage set trackedWindow weekly
bb plugin config opencode-usage set accentColor blue
bb plugin config opencode-usage set useOpenCodeSignIn true
```

`composerWidget` hides or shows the composer ring. `trackedWindow` picks what
the ring's percentage measures: `tightest`, `rolling` (5-hour), `weekly`, or
`monthly`. `accentColor` picks the ring and percentage color; warning and limit
states still use the theme's warning colors. The `foreground` option follows
the theme foreground, so it is white in dark themes and black in light themes.
The same three controls are on the **OpenCode usage** page under **Display**,
and in the plugin settings.

`useOpenCodeSignIn` is off by default. It lets the plugin fall back to the
generic `opencode` account credential when no `opencode-go` credential works.
Enable it only when that account is the same one that owns the Go plan; a
different account would show its allowance. The plugin prefers `opencode-go`
credentials first.

### API key

Create an OpenCode **Restricted** key with **Usage: Read** permission and a
30–90 day expiry, then paste it into **Settings → Plugins → OpenCode usage**.
Revoke the key when you stop using the plugin. The key is stored server-side
in BB's secret store and is never returned to the plugin UI.

When no key is configured, the plugin reads the `opencode-go` entry from the
local OpenCode CLI store: `opencode.db` under `~/.local/share/opencode`,
`$XDG_DATA_HOME/opencode`, or `%LOCALAPPDATA%\opencode`, plus legacy
`auth.json` in the same directories. The generic `opencode` account entry is
read only when `useOpenCodeSignIn` is enabled.

BB plugins run with full trust in the BB server process. Install this plugin
from a source and release you trust, and review the release diff before
updating.

## Types & API reference

The plugin API ships as the npm package `@get-bb/plugin-sdk`, pinned to an
exact version in `devDependencies` (`0.6.157` — the SDK of the BB
that scaffolded this plugin). After `npm install`, the full surface is on disk
at:

```
node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts      # backend
node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk-app.d.ts  # frontend
```

Your editor and `tsc` resolve `@get-bb/plugin-sdk` there through ordinary node
resolution — no path mapping. These are readable declarations: open them for an
exact signature.

The SDK surface grows with every BB release, so the pin has to track the BB you
actually run:

```
bb plugin types          # sync this plugin's SDK surface to the running BB
bb plugin types --check  # CI: fail when it does not match
```

Ask BB to write plugins for you: the `bb-plugin-authoring` skill documents
the whole surface with examples.

Confused by the API, or need something the types don't explain? Clone the BB
repo and read the source: <https://github.com/get-bb/bb>.
