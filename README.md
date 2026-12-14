# Dreamscapes

Pick a scenery and watch it come alive. Every scene is drawn live in your browser with [three.js](https://threejs.org): no images, no video, just maths, light and a bit of noise.

| Key | Scene | What you see |
| --- | --- | --- |
| 1 | **Golden Sea** | The sun sinking into open water, with glittering waves and lit clouds |
| 2 | **Misty Pines** | Dawn light pouring through fog and a sleeping pine forest |
| 3 | **Alpenglow** | First light on snowy peaks, sometimes with falling snow |
| 4 | **Aurora Lake** | Northern lights and the Milky Way mirrored in a still mountain lake |
| 5 | **Dune Dusk** | Last light raking across a sea of sand dunes under a crescent moon |

Each scene has endless variations. Press **R** (or *New variation*) to roll a new one; the address bar keeps the scene and its seed (`#aurora-lake/1234`), so you can share a favourite.

## Controls

- **1–5** or the dock: choose a scene (arrow keys step through them)
- **R**: new variation
- **S**: save the current frame as a PNG
- **H**: hide everything but the view
- **F**: full screen
- **Space**: pause time
- Move the mouse for a little parallax

Add `?hq` to the address for a sharper picture on high-resolution screens. The page lowers its own resolution if your machine struggles.

## Run it locally

It's a static site with no build step. Serve the folder with any web server and open it:

```sh
npx serve .
# or
python3 -m http.server 8000
```

(Opening `index.html` straight from disk won't work, because browsers block ES modules on `file://`.)

## How it works

- `src/atmosphere.js`: one sky model drives the sky dome, the height fog on every surface and the reflections, so distant hills fade into exactly the colour of the sky behind them. It also draws stars, the Milky Way, auroras, the moon and clouds.
- `src/terrain.js`: heightfield terrain with sun light, soft shadows, sky light and ambient occlusion baked into vertex colours once at load.
- `src/ocean.js`: Gerstner waves plus per-pixel ripples, sky reflections and sun glitter.
- `src/trees.js`, `src/particles.js`: instanced pines and drifting snow or dust.
- `src/post.js`: light shafts, vignette and film grain, on top of three.js bloom and ACES tone mapping.
- `src/scenes/*.js`: one file per scene. A scene's `build()` gets a seeded random generator and returns its post settings and a camera path. Adding a scene means adding a file and listing it in `src/scenes/index.js`.

## Credits

- [three.js](https://github.com/mrdoob/three.js) (MIT), vendored in `vendor/three`.
- Hash functions from "Hash without Sine" by Dave Hoskins (MIT).
