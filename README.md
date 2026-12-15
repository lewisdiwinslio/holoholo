# Holoholo

Hawaiʻi Island outdoor conditions app. `test/` holds a phone test page that checks which data sources a phone can read.

## The app
`index.html` is the app (GitHub Pages serves it at https://lewisdiwinslio.github.io/holoholo/). On open it shows the
conditions saved on the phone with their own times, then reads NWS, NOAA tides, USGS and Open-Meteo itself
(`src/phone-data.js`) and lays Claude's notes from `data/notes.json` (closures, Kīlauea, brown water, surf notes) on top.
Refresh reads the public services again and, when a GitHub key is saved under Settings and keys on the Conditions page, publishes a `refresh-*`
release that starts the Claude notes run (`REFRESH.md`), then watches `data/notes.json` for up to 15 minutes. The key,
favourites and saved conditions stay in the phone's own storage. `sw.js` lets the app open offline.

Tests: `node src/test.js` (data layer) and `node test/standalone.test.js` (the app with a stubbed network).
