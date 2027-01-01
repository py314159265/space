# space.example.com

Static site for [space.example.com](https://space.example.com), published with GitHub Pages from the `main` branch at the repository root.

## Explorers of the Solar System

The 3D atlas is at [`/probes/`](probes/). Planets are drawn from orbital elements. Spacecraft tracks come from JPL Horizons and are stored in `data/probes.json`. three.js r170 is vendored in `probes/vendor/`.

The phone planetarium is at [`/sky/`](sky/). The coffee game is at [`/coffee/`](coffee/). The beach run is at [`/seagle/`](seagle/). Two friends can play at [`/battleship/`](battleship/). The methane sea is at [`/titan/`](titan/) (v0.9), a modified derivative of [Abyssal Garden](https://github.com/Noniv/abyssal-garden) by Maksymilian Dendura (MIT). Its licence is `titan/LICENSE`. The sunset race is at [`/racer/`](racer/). Asset credits are in `racer/CREDITS.txt`.

| Path | Purpose |
| --- | --- |
| `index.html` | Landing page |
| `probes/` | Atlas |
| `sky/` | Phone planetarium |
| `coffee/` | Phone coffee game |
| `seagle/` | Shoreline runner. Swipe or use the arrow keys. |
| `battleship/` | Two-player game. The page is static. Each table lives in the worker under `battleship/worker/`, addressed from `battleship/config.js`. |
| `titan/` | Kraken Mare v0.9, a WebGPU dive. A modified derivative of Abyssal Garden (Maksymilian Dendura, MIT). Source is in `titan/source/`, the licence is `titan/LICENSE`, and the build writes `titan/index.html`. |
| `racer/` | Coastline, a three-lap arcade race on a sunset seafront. three.js r170 is vendored in `racer/vendor/`. |
| `data/probes.json` | Bundled Horizons tracks |
| `scripts/fetch_probes.py` | Refresh those tracks |
| `.github/workflows/update-probes.yml` | Daily update, committed back to this repo |
| `CNAME` | Custom domain |
| `.nojekyll` | Skip Jekyll |

## Pages

In **Settings → Pages**, deploy from branch `main`, folder `/ (root)`. The `CNAME` file is `space.example.com`.

## Data

`.github/workflows/update-probes.yml` runs `scripts/fetch_probes.py` once a day, and can be started by hand from the Actions tab. It commits `data/probes.json` in this repository only when the file changed. The workflow sets `permissions: contents: write`. If a push is still rejected, set **Settings → Actions → General → Workflow permissions** to **Read and write permissions**.

A target keeps its previous samples when Horizons fails, so one bad response does not wipe a track.

## Run locally

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000/> and <http://localhost:8000/probes/>. The atlas requests `data/probes.json` over HTTP, so use a static server rather than a `file://` URL.

Rebuild the Titan page after editing `titan/source/`:

```sh
npm install --prefix titan/source
npm run build --prefix titan/source
```

## Battleship

The game is a static page at `/battleship/`. A pink coat of the same game is at `/battleship/pink/`; both use the same tables. Sit down with a table name and a passcode. An unused name opens the table; the same name and passcode takes the other seat. The server keeps both fleets and only reports hits, misses, and ships that have sunk. A refresh uses a seat token stored in the browser so the same person sits back down.

While the page is opened on localhost it talks to a worker on port 8787. Otherwise it uses the address in `battleship/config.js`.

```sh
npx wrangler@4.54.0 dev --cwd battleship/worker
python3 -m http.server 8000
```

Open <http://localhost:8000/battleship/> in two windows. Pushing `battleship/worker/` to `main` runs `.github/workflows/battleship-worker.yml`, which needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The same workflow can be started by hand from the Actions tab. It does not attach a custom domain.
