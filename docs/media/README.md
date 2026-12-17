# README animation

`demo.gif` and `demo.mp4` show the free scripted demo: real Machina output and real
checks, with captions added. The habits in the last scene are sample data; the app is
the one built during the recording.

To make them again you need [VHS](https://github.com/charmbracelet/vhs), `ffmpeg`,
Google Chrome and the Node version in `.nvmrc`. From the repo root:

```sh
export MACHINA_ROOT="$PWD" OUT="$(mktemp -d)"
export FACTORY_RUNS_DIR="$OUT/runs" MACHINA_PREVIEWS_DIR="$OUT/previews"
(cd "$OUT" && npm init -y && npm install playwright-core && vhs "$MACHINA_ROOT/docs/media/demo.tape")
node docs/media/compose.mjs "$OUT"          # writes demo.gif and demo.mp4 to $OUT
node docs/media/compose.mjs "$OUT" 4.5 11   # or stills at these seconds, to $OUT/stills
```

Captions, timing and highlighted lines are in `scenes.js`. Recordings vary slightly, so
check its clip times against the new one.

## Live style preview

From the repo root, run:

```sh
node docs/media/preview.mjs
```

Open http://127.0.0.1:4173 and choose a scene. Edit `tokens.css` to change fonts,
title and body sizes, colors, spacing, and card styling; edit `scenes.js` for
captions and quote text. Saving automatically reloads the preview and keeps the
selected scene. These same styles and captions are used by `compose.mjs` when
exporting, so no GIF regeneration is needed while adjusting the design.

The preview needs only Node. Terminal and app panels use illustrative sample
content, not recorded output; it previews their framing and the shared wrapper.
Terminal glyphs in an actual export come from the recording, so change
`demo.tape` and record again to change its font or text colors. Use the stills
command above to verify exact recorded content before a full export.

Set `PORT=4174` (or another port) if the default port is already in use.
