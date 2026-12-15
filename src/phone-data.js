/* Holoholo phone data layer.
   The phone fetches public forecast APIs itself and builds the same documents the app already takes:
   onLatest(doc) for "conditions/latest", onHourly("conditions/hourly-1"/"-2", doc) for the hour-by-hour tables.
   Everything here is plain browser JS. The build* and parse* functions are pure (raw API JSON in, doc pieces out);
   fetchAll() does the network calls with an injected fetch. Nothing is invented: a value that no response gave
   is left out and the reason goes in `gaps`.
   Times: Hawaiʻi is UTC-10 all year (no DST), so local time is plain arithmetic, no Intl needed. */
(function (root) {
"use strict";

/* ---------- constants ---------- */

const HR = 36e5, HST = -10 * HR;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NWS = "https://api.weather.gov";

/* The 17 forecast points. name/short/point/src are copied from the Claude-built latest.json.
   hilo has no entry in latest.json's `areas` (the island-wide days[] are Hilo's), so it only feeds days[] and the hourly table. */
const MC = (la, lo) => `https://forecast.weather.gov/MapClick.php?lat=${la}&lon=${lo}`;
const AREAS = {
  hilo:     { lat: 19.705, lon: -155.08,  near: "near Hilo" },
  puna:     { lat: 19.45,  lon: -154.87,  name: "Lower Puna, near Pāhoa (170 ft)", short: "for lower Puna", src: MC(19.45, -154.87), near: "in lower Puna" },
  volcano:  { lat: 19.42,  lon: -155.25,  name: "Kīlauea summit area (3,600 ft)", short: "at Kīlauea's summit", src: MC(19.42, -155.25), near: "at Kīlauea's summit" },
  mountain: { lat: 19.77,  lon: -155.47,  name: "High mountains, from Maunakea at 9,700 ft", short: "for the high mountains", src: MC(19.77, -155.47) },
  north:    { lat: 19.85,  lon: -155.12,  name: "Hilo's north coast, Pepeʻekeo (400 ft)", short: "for the north coast", src: MC(19.85, -155.12), near: "on Hilo's north coast" },
  hamakua:  { lat: 20.037, lon: -155.44,  name: "Hāmākua, near Honokaʻa (2,200 ft)", short: "near Honokaʻa", src: MC(20.037, -155.44) },
  saddle:   { lat: 19.68,  lon: -155.35,  name: "Saddle Road (5,300 ft)", short: "on the Saddle", src: MC(19.68, -155.35) },
  secoast:  { lat: 19.29,  lon: -155.11,  name: "Southeast coast, end of Chain of Craters Road", short: "for the southeast coast", src: MC(19.29, -155.11) },
  kau:      { lat: 19.14,  lon: -155.5,   name: "Kaʻū coast near Punaluʻu", short: "on the Kaʻū coast", src: MC(19.14, -155.5) },
  kahuku:   { lat: 19.09,  lon: -155.72,  name: "Ocean View and Kahuku", short: "around Ocean View", src: MC(19.09, -155.72) },
  kalae:    { lat: 18.95,  lon: -155.68,  name: "South Point (Ka Lae)", short: "at South Point", src: MC(18.95, -155.68) },
  kona:     { lat: 19.64,  lon: -156.0,   name: "Kona coast, Kailua-Kona", short: "for the Kona coast", src: MC(19.65, -155.99) },
  konaup:   { lat: 19.62,  lon: -155.95,  name: "Kona uplands, Hōlualoa (1,400 ft)", short: "for upcountry Kona", src: MC(19.61, -155.95) },
  kohala:   { lat: 19.94,  lon: -155.86,  name: "Kohala coast, Mauna Lani", short: "for the Kohala coast", src: MC(19.94, -155.85) },
  nkohala:  { lat: 20.24,  lon: -155.83,  name: "North Kohala, Hāwī", short: "for North Kohala", src: MC(20.24, -155.84) },
  waimea:   { lat: 20.02,  lon: -155.67,  name: "Waimea town (2,700 ft)", short: "for Waimea", src: MC(20.01, -155.67) },
  skona:    { lat: 19.42,  lon: -155.9,   name: "South Kona coast, Hōnaunau", short: "for the South Kona coast", src: MC(19.42, -155.9) }
};
// latest.json stores point as "lat,lon" text; kona's differs slightly from the lookup point (kept as the doc had it).
const POINT_TXT = { kona: "19.65,-156.0" };
/* Which hourly doc carries which areas (same split the app's own refresh uses: east in hourly-1, west in hourly-2). */
const EAST = ["hilo", "puna", "volcano", "mountain", "north", "hamakua", "saddle", "secoast"];
const WEST = ["kau", "kahuku", "kalae", "kona", "konaup", "kohala", "nkohala", "waimea", "skona"];
/* days[] (the island-wide Hilo-side days) come from Hilo's point forecast; if Hilo fails, the next east-side point stands in. */
const DAY_SRC = ["hilo", "north", "puna"];
const COLS = ["temp F", "rain %", "cloud %", "wind mph", "wind from deg"];
const HOURS = 168;

const TIDE = { east: { id: "1617760", name: "Hilo" }, west: { id: "1617433", name: "Kawaihae" } };

/* River gauges kept from latest.json. pct = cfs as a percent of a typical December flow.
   ESTIMATE TO VERIFY: decMedianCfs is not a USGS statistic read here. 75 cfs is what the two newest Claude-built docs imply
   (1920 cfs → 2560%, 2240 cfs → 2947%); the Dec 11 built-in snapshot implied about 124 cfs (608 cfs → 492%).
   floodFt = 18 ft matches every doc (ft + below = 18). Check both against USGS/NWS before trusting the "× normal" line. */
const RIVERS = [{ id: "wailuku", site: "16704000", name: "Wailuku River at Piʻihonua", spots: ["wailuku", "boilingpots"],
  decMedianCfs: 75, floodFt: 18, src: "https://waterdata.usgs.gov/monitoring-location/USGS-16704000/" }];

const AIR_AT = { lat: 19.705, lon: -155.08, where: "Hilo (model estimate)" };
/* Dec 15: the same model read at a point in each part of the island, so Conditions can show the air where you picked.
   Hilo stays first: it is latest.air, the reading the app showed before. */
const AIR_PTS = [[19.705, -155.08, "Hilo"], [19.64, -155.99, "Kona"], [19.48, -155.92, "South Kona"], [19.93, -155.8, "Waikoloa"],
  [20.02, -155.67, "Waimea"], [20.24, -155.83, "Hāwī"], [19.08, -155.57, "Kaʻū"]];
/* UV index (Dec 14): Open-Meteo's model forecast for four kinds of place, read with the rest on Refresh. */
const UV_AT = [["east", 19.72, -155.07, "the Hilo coast"], ["west", 19.64, -155.99, "the Kona coast"], ["kau", 19.03, -155.6, "the Kaʻū coast"], ["summit", 19.82, -155.47, "Maunakea's summit"]];
const UV_WORDS = [[2, "low"], [5, "moderate"], [7, "high"], [10, "very high"], [99, "extreme"]];

/* Links the app's bulletins look up by name (SRC("nws forecast"), "surf forecast", "watches", "usgs", "national park"). */
const SOURCES = [
  ["NWS forecast, Hilo", MC(19.705, -155.08)],
  ["NWS surf forecast", "https://www.weather.gov/hfo/SRF"],
  ["NOAA tides, Hilo", "https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=1617760"],
  ["NOAA tides, Kawaihae", "https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=1617433"],
  ["NWS watches and warnings", "https://www.weather.gov/hfo/watchwarn"],
  ["USGS Kīlauea updates", "https://www.usgs.gov/volcanoes/kilauea/volcano-updates"],
  ["Volcanoes National Park alerts", "https://www.nps.gov/havo/planyourvisit/conditions.htm"],
  ["Wailuku River level (USGS)", "https://waterdata.usgs.gov/monitoring-location/USGS-16704000/"],
  ["Air quality model (Open-Meteo)", "https://open-meteo.com/en/docs/air-quality-api"],
  ["UV index model (Open-Meteo)", "https://open-meteo.com/en/docs"]
];
/* Fields that only the Claude notes file supplies. Listed once in gaps until mergeNotes() brings them in. */
const NOTES_GAP = "Not in this phone refresh: park closures, Kīlauea's eruption notes, brown water advisories and vog plume notes.";

/* ---------- time helpers (HST) ---------- */

const pad = n => String(n).padStart(2, "0");
function hst(ms) { const d = new Date(ms + HST); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay() }; }
/** "Sun Dec 13" — the app's day key (days[].date, areas[k].days keys). */
function dateLabel(ms) { const p = hst(ms); return `${DOW[p.dow]} ${MON[p.mo]} ${p.d}`; }
/** "9:05 AM"; whole hours as "9 AM" when short. */
function clock(ms, short) { const p = hst(ms); const h = (p.h % 12) || 12, ap = p.h < 12 ? "AM" : "PM"; return short && !p.mi ? `${h} ${ap}` : `${h}:${pad(p.mi)} ${ap}`; }
/** "Sun Dec 13, 9:05 AM" — the form the app's atTime() reads back for ages. */
function stamp(ms, short) { return `${dateLabel(ms)}, ${clock(ms, short)}`; }
/** "2026-12-13T09:00:00-10:00" */
function isoHST(ms) { const p = hst(ms), s = new Date(ms + HST).getUTCSeconds(); return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(s)}-10:00`; }
const dayStart = ms => ms - ((ms + HST) % (24 * HR) + 24 * HR) % (24 * HR);
const hourFloor = ms => Math.floor(ms / HR) * HR; // HST is a whole-hour offset, so UTC hours are local hours
const toMs = x => x instanceof Date ? +x : typeof x === "number" ? x : typeof x === "string" ? Date.parse(x) : Date.now();

/** ISO 8601 duration → ms. NWS grids use PT1H, PT3H, P1D, P1DT6H, P7DT14H… (no years/months in practice). */
function parseDur(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(s || ""));
  if (!m || s === "P" || s === "PT") return NaN;
  return ((+m[1] || 0) * 24 + (+m[2] || 0)) * HR + (+m[3] || 0) * 6e4 + (+m[4] || 0) * 1e3;
}

/* ---------- NWS gridpoints → hourly rows ---------- */

/* Unit conversions keyed by the grid's "uom" (WMO unit codes). Unknown units give no values rather than wrong ones. */
const CONV = {
  temp: { "wmoUnit:degC": c => c * 9 / 5 + 32, "wmoUnit:degF": f => f, "wmoUnit:K": k => (k - 273.15) * 9 / 5 + 32 },
  speed: { "wmoUnit:km_h-1": v => v / 1.609344, "wmoUnit:m_s-1": v => v * 2.2369363, "wmoUnit:kt": v => v * 1.1507794, "wmoUnit:mi_h-1": v => v },
  pct: { "wmoUnit:percent": v => v },
  deg: { "wmoUnit:degree_(angle)": v => v % 360 }
};
/** One grid layer {uom, values:[{validTime:"<start>/<duration>", value}]} → Map(hourMs → value).
    Each value covers every whole hour from its start for its duration ("2026-12-13T10:00:00+00:00/PT3H" = 10Z, 11Z, 12Z). */
function expandLayer(layer, kind) {
  const out = new Map();
  if (!layer || !Array.isArray(layer.values)) return out;
  const f = CONV[kind][layer.uom || "wmoUnit:percent"];
  if (!f) return out;
  for (const v of layer.values) {
    if (!v || v.value == null || typeof v.value !== "number") continue;
    const [a, b] = String(v.validTime || "").split("/"), t0 = Date.parse(a), dur = parseDur(b);
    if (isNaN(t0) || !(dur > 0)) continue;
    for (let t = Math.ceil(t0 / HR) * HR; t < t0 + dur; t += HR) out.set(t, Math.round(f(v.value)));
  }
  return out;
}
/** Grid JSON → {start, rows} of [temp F, rain %, cloud %, wind mph, wind from deg], one row per hour from the current hour.
    Rows stop at the first hour any of the five is missing (the app treats a short row as the end of the table). */
function buildHourlyRows(grid, nowMs, hours = HOURS) {
  const P = grid && grid.properties || {};
  const L = [expandLayer(P.temperature, "temp"), expandLayer(P.probabilityOfPrecipitation, "pct"), expandLayer(P.skyCover, "pct"),
    expandLayer(P.windSpeed, "speed"), expandLayer(P.windDirection, "deg")];
  let start = hourFloor(nowMs);
  // The current hour can be missing just after a grid update starts later; step forward up to 3 hours to the first full one.
  for (let i = 0; i < 3 && !L.every(m => m.has(start)); i++) start += HR;
  const rows = [];
  for (let i = 0; i < hours; i++) {
    const t = start + i * HR, r = L.map(m => m.get(t));
    if (r.some(v => typeof v !== "number")) break;
    rows.push(r);
  }
  return { start, rows };
}

/* ---------- NWS /forecast periods → day entries ---------- */

/* Sentence-case NWS's Title Case shortForecast ("Mostly Sunny then Scattered Rain Showers" → "Mostly sunny, then scattered rain showers"). */
function skyText(p) {
  let s = String(p.shortForecast || "").trim();
  if (!s) return "";
  s = s.toLowerCase().replace(/ then /g, ", then ");
  // Wind words the app reads from sky (windy/breezy lower exposed spots) come only from NWS's own detailed text.
  const det = String(p.detailedForecast || "");
  if (/\bwindy\b/i.test(det) && !/windy/.test(s)) s += ", windy"; else if (/\bbreezy\b/i.test(det) && !/breezy|windy/.test(s)) s += ", breezy";
  return s[0].toUpperCase() + s.slice(1);
}
/* Period temperature: a number with temperatureUnit, or (with the API's quantitative-values option) {unitCode, value}. */
function periodTempF(p) {
  const t = p.temperature;
  if (typeof t === "number") return p.temperatureUnit === "C" ? Math.round(t * 9 / 5 + 32) : t;
  if (t && typeof t.value === "number") return Math.round(/degC/.test(t.unitCode || "") ? t.value * 9 / 5 + 32 : t.value);
  return null;
}
/* "10 to 15 mph" → "10–15 mph"; with direction "NE 10–15 mph" (the app reads the leading compass word and the numbers). */
function windText(p) {
  const sp = typeof p.windSpeed === "string" ? p.windSpeed.replace(/\s+to\s+/, "–").trim() : "";
  if (!sp) return "";
  return `${p.windDirection ? p.windDirection + " " : ""}${sp}`;
}
/* A period's rain chance. NWS gives null when it has no PoP for the period; then use the highest hourly grid PoP
   inside the period (same forecast, finer grain). Neither → null (the day is left out). */
function periodRain(p, popMap) {
  const v = p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value;
  if (typeof v === "number") return Math.round(v);
  if (!popMap) return null;
  const a = Date.parse(p.startTime), b = Date.parse(p.endTime);
  let mx = null;
  for (let t = hourFloor(a); t < b; t += HR) if (popMap.has(t)) mx = Math.max(mx == null ? 0 : mx, popMap.get(t));
  return mx;
}
/** /forecast JSON (+ optional grid for PoP fallback) → { "Mon Dec 14": {rain, sky, hi, wind, night} } in period order.
    A date uses its daytime period; a date with only a night period left (evenings) uses that, with "low NN°F". */
function forecastDays(fc, grid) {
  const periods = fc && fc.properties && Array.isArray(fc.properties.periods) ? fc.properties.periods : [];
  const pop = grid ? expandLayer((grid.properties || {}).probabilityOfPrecipitation, "pct") : null;
  const out = {};
  for (const p of periods) {
    const t = Date.parse(p.startTime);
    if (isNaN(t)) continue;
    const k = dateLabel(t), have = out[k];
    if (have && !have.night) continue;           // keep the day period
    if (have && have.night && !p.isDaytime) continue;
    const rain = periodRain(p, pop), tf = periodTempF(p);
    if (rain == null || tf == null) continue;
    out[k] = { rain, sky: (p.isDaytime ? "" : "Tonight: ") + skyText(p), hi: p.isDaytime ? `high ${tf}°F` : `low ${tf}°F`, wind: windText(p), night: !p.isDaytime };
  }
  return out;
}
/** Area entry in latest.json's shape: {name, short, point, src, days:{label:{rain, sky, hi}}, issued}. */
function buildArea(id, fc, grid) {
  const A = AREAS[id], D = forecastDays(fc, grid), days = {};
  for (const k in D) days[k] = { rain: D[k].rain, sky: D[k].sky, hi: D[k].hi };
  const up = Date.parse((fc.properties || {}).updateTime);
  return { name: A.name, short: A.short, point: POINT_TXT[id] || `${A.lat},${A.lon}`, src: A.src, days,
    ...(isNaN(up) ? {} : { issued: `NWS point forecast updated ${stamp(up)} HST` }) };
}

/* ---------- surf (NWS SRF text) ---------- */

/* HFO's surf forecast is fixed-width text. Per island a header line ending in "-", then a column header naming periods
   ("Today", "Tonight", "Tuesday"…), often a second line splitting each day into AM/PM, then rows like
   "Surf along east facing shores.      5-7       5-7       4-6". Big Island sections are named "Big Island…" (one
   section, or Windward/Leeward). Columns are matched by count when it fits, otherwise by text position. */
const FACES = ["north", "east", "south", "west"];
const PERIOD_RE = /\b(Today|Tonight|This Afternoon|This Evening|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\b/gi;
const WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
function periodDate(word, issuedMs) {
  const w = word.toLowerCase(), base = dayStart(issuedMs);
  if (/today|tonight|this/.test(w)) return dateLabel(base + 12 * HR);
  const want = WEEK.indexOf(w), have = hst(issuedMs).dow;
  const add = ((want - have + 7) % 7) || 7;
  return dateLabel(base + add * 24 * HR + 12 * HR);
}
/** SRF productText → { "Mon Dec 14": { east:{lo,hi}, west:{…}, … } } for the Big Island only. */
function parseSRF(text, issuedMs) {
  const lines = String(text || "").replace(/\r/g, "").split("\n"), out = {};
  let inBI = false, cols = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*[A-Z][A-Za-z .ʻ']+-\s*$/.test(ln)) { inBI = /big island|hawaii island|hawaiʻi island/i.test(ln); cols = null; continue; }
    if (!inBI) continue;
    // A column header holds only period words (and maybe "Shores"); an outlook sentence naming a weekday is not one.
    if ((ln.match(PERIOD_RE) || []).length && !ln.replace(PERIOD_RE, "").replace(/\bShores\b/i, "").trim()) {
      // Column header. Each period word has a position; an AM/PM line right under it splits that period in two.
      const per = [];
      ln.replace(PERIOD_RE, (m, w, at) => { per.push({ date: periodDate(w, issuedMs), c: at + m.length / 2, part: /tonight|evening/i.test(w) ? "tonight" : "" }); return m; });
      let j = i + 1; while (j < lines.length && !lines[j].trim()) j++;
      const sub = j < lines.length && /^\s*((AM|PM)\s*)+$/i.test(lines[j]) ? [] : null;
      if (sub) { lines[j].replace(/AM|PM/gi, (m, at) => { sub.push({ c: at + 1, part: m.toUpperCase() === "AM" ? "in the morning" : "in the afternoon" }); return m; }); i = j; }
      cols = [];
      if (sub && sub.length) {
        const used = new Set();
        for (const x of sub) { const p = per.reduce((a, b) => Math.abs(b.c - x.c) < Math.abs(a.c - x.c) ? b : a); used.add(p); cols.push({ date: p.date, c: x.c, part: x.part }); }
        per.filter(p => !used.has(p)).forEach(p => cols.push(p));
        cols.sort((a, b) => a.c - b.c);
      } else cols = per;
      continue;
    }
    const m = /surf along (north|east|south|west)[ -]facing shores\.?/i.exec(ln);
    if (!m || !cols || !cols.length) continue;
    const face = m[1].toLowerCase(), vals = [];
    ln.slice(m.index + m[0].length).replace(/<?\d+(?:-\d+)?\+?|\bflat\b/gi, (v, at) => { vals.push({ v, c: m.index + m[0].length + at + v.length / 2 }); return v; });
    vals.forEach((x, n) => {
      const col = vals.length === cols.length ? cols[n] : cols.reduce((a, b) => Math.abs(b.c - x.c) < Math.abs(a.c - x.c) ? b : a);
      const r = /flat/i.test(x.v) ? [0, 0] : x.v.replace(/[<+]/g, "").split("-").map(Number);
      const lo = r[0], hi = r.length > 1 ? r[1] : r[0];
      const e = ((out[col.date] = out[col.date] || {})[face] = out[col.date][face] || { lo, hi, parts: [] });
      e.lo = Math.min(e.lo, lo); e.hi = Math.max(e.hi, hi); e.parts.push({ part: col.part || "", lo, hi });
    });
  }
  return out;
}
const ftTxt = r => r.lo === r.hi ? `${r.hi} ft` : `${r.lo}–${r.hi} ft`;
/* "8–12 ft, 4–6 ft in the morning": the day's peak column first (the app shows the text before the first comma), then
   any other column that differs. surfMax is the peak's top. */
function rangeTxt(r) {
  const P = r.parts && r.parts.length ? r.parts : [r], pk = P.reduce((a, b) => b.hi > a.hi || (b.hi === a.hi && b.lo > a.lo) ? b : a);
  const rest = P.filter(x => x !== pk && (x.lo !== pk.lo || x.hi !== pk.hi) && x.part).map(x => `${ftTxt(x)} ${x.part}`);
  return [ftTxt(pk) + (pk.part && rest.length ? ` ${pk.part}` : ""), ...rest].join(", ");
}

/* ---------- alerts ---------- */

/* Hawaiʻi Island marine zones: PHZ122 windward, PHZ123 leeward, PHZ124 southeast waters; PHZ121 is the ʻAlenuihāhā
   Channel between Maui and the Big Island (kept: it is the water off North Kohala). Land zones are matched by name,
   since the zone names are stable and readable while HIZ numbers have been renumbered over the years. */
const BI_MARINE = new Set(["PHZ121", "PHZ122", "PHZ123", "PHZ124"]);
const BI_NAME = /\b(Big Island|Hawaii Island|Kona|Kohala|Kau|Hilo|Puna|Hamakua|Mauna Kea|Maunakea|Mauna Loa|Kilauea)\b/i;
const plain = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f\u02bb\u2018\u2019']/g, ""); // "Kaʻū" → "Kau"
function isBigIsland(pr) {
  const ugc = (pr.geocode && pr.geocode.UGC) || [];
  if (ugc.some(z => BI_MARINE.has(z))) return true;
  return String(pr.areaDesc || "").split(/;\s*/).some(a => BI_NAME.test(plain(a)));
}
const field = (desc, key) => { const m = new RegExp("\\*\\s*" + key + "\\.\\.\\.([\\s\\S]*?)(?:\\n\\s*\\n|\\n\\*|$)").exec(String(desc || "")); return m ? m[1].replace(/\s+/g, " ").trim().replace(/\.$/, "") : ""; };
/** /alerts/active?area=HI → [{t, d, starts, ends}] for Hawaiʻi Island, as the app reads them. */
function parseAlerts(json, nowMs) {
  const F = json && Array.isArray(json.features) ? json.features : [];
  const out = [];
  for (const f of F) {
    const p = f && f.properties;
    if (!p || p.status && p.status !== "Actual" || p.messageType === "Cancel" || !p.event || !isBigIsland(p)) continue;
    const end = p.ends || p.expires, start = p.onset || p.effective;
    if (end && Date.parse(end) <= nowMs) continue;
    // Title: the event plus the Big Island zones it names, short ("Small Craft Advisory, Big Island waters").
    const bi = String(p.areaDesc || "").split(/;\s*/).filter(z => BI_NAME.test(plain(z)) || /alenuihaha/i.test(plain(z)));
    const zs = bi.join(", "), marine = bi.length && bi.every(z => /waters|channel/i.test(z));
    const where = bi.length && bi.length <= 2 && zs.length <= 50 ? zs : marine ? "Big Island waters" : "Big Island";
    const what = field(p.description, "WHAT"), nh = p.parameters && Array.isArray(p.parameters.NWSheadline) ? p.parameters.NWSheadline[0] : "";
    // A statewide WHAT text often has a sentence just for the Big Island; keep that one when it does.
    const ss = what.split(/(?<=\.)\s+/), own = ss.filter(x => /big island|hawaii island/i.test(x));
    const a = { t: `${p.event}, ${where}`, d: (own.length && own.length < ss.length ? own.join(" ").replace(/\.$/, "") : what) || nh || p.headline || "" };
    if (start) a.starts = start;
    if (end) a.ends = end;
    a._desc = String(p.description || ""); // read by surfFlags, removed before the doc is returned
    a._event = p.event;
    out.push(a);
  }
  return out;
}
/** High Surf Advisory/Warning → which shores are flagged on which dates ({ "Tue Dec 15": {west:true} }). */
function surfFlags(alerts, labels) {
  const out = {};
  for (const a of alerts) {
    if (!/high surf/i.test(a._event || a.t)) continue;
    // "North and west facing shores of Niihau, Kauai, Oahu, and west facing shores of the Big Island": only the facing
    // words of the clause that names the Big Island count. No such clause: any facing words; none at all: every shore.
    const txt = plain(field(a._desc, "WHERE") || a._desc || a.t).replace(/\s+/g, " ").toLowerCase();
    const cl = /((?:north|east|south|west)(?:(?:,|,? and) (?:north|east|south|west))*)[ -]facing shores of (?:(?!facing).)*?(?:big island|hawaii island)/.exec(txt);
    let faces = FACES.filter(f => new RegExp("\\b" + f + "\\b").test(cl ? cl[1] : txt));
    if (!faces.length) faces = FACES.slice();
    const s = a.starts ? Date.parse(a.starts) : -Infinity, e = a.ends ? Date.parse(a.ends) : Infinity;
    for (const L of labels) {
      const d0 = L.t0, d1 = d0 + 24 * HR;
      if (s < d1 && e > d0) faces.forEach(f => { (out[L.k] = out[L.k] || {})[f] = true; });
    }
  }
  return out;
}

/* ---------- tides, river, volcano, air ---------- */

/** NOAA CO-OPS hilo predictions {predictions:[{t:"2026-12-14 06:39", v:"2.412", type:"H"}]} (time_zone=lst_ldt = HST
    here) → { "Mon Dec 14": [["6:39 AM","H",2.4], …] }. An {error:{message}} body throws. */
function parseTides(json) {
  if (!json || json.error) throw new Error(json && json.error && json.error.message || "no predictions");
  const out = {};
  for (const p of json.predictions || []) {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(p.t || ""), v = parseFloat(p.v);
    if (!m || isNaN(v) || (p.type !== "H" && p.type !== "L")) continue;
    const ms = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) - HST; // local station time → UTC ms
    (out[dateLabel(ms)] = out[dateLabel(ms)] || []).push([clock(ms), p.type, Math.round(v * 10) / 10 || 0]);
  }
  return out;
}
/** USGS readings → {cfs, ft, cfsAt, ftAt}. Accepts the OGC API "latest-continuous" GeoJSON (value is a string,
    parameter_code 00060 = discharge ft³/s, 00065 = gage height ft) or the old NWIS IV {value:{timeSeries:[…]}}. */
function parseRiver(json) {
  const r = {};
  const put = (code, val, at) => {
    const v = parseFloat(val), t = Date.parse(at);
    if (isNaN(v) || isNaN(t) || v <= -999999) return; // NWIS noDataValue is -999999
    const k = code === "00060" ? "cfs" : code === "00065" ? "ft" : null;
    if (k && !(r[k + "At"] > t)) { r[k] = v; r[k + "At"] = t; }
  };
  if (json && Array.isArray(json.features)) for (const f of json.features) { const p = f.properties || {}; put(p.parameter_code, p.value, p.time); }
  else for (const s of (json && json.value && json.value.timeSeries) || []) {
    const code = s.variable && s.variable.variableCode && s.variable.variableCode[0] && s.variable.variableCode[0].value;
    const vals = (s.values && s.values[0] && s.values[0].value) || [];
    const last = vals[vals.length - 1];
    if (last) put(code, last.value, last.dateTime);
  }
  return r;
}
function buildRiver(R, reading) {
  if (typeof reading.cfs !== "number" || typeof reading.ft !== "number") return null;
  const at = Math.min(reading.cfsAt, reading.ftAt);
  return { id: R.id, name: R.name, spots: R.spots.slice(), cfs: Math.round(reading.cfs), ft: Math.round(reading.ft * 100) / 100,
    pct: Math.round(reading.cfs / R.decMedianCfs * 100), below: Math.round((R.floodFt - reading.ft) * 10) / 10,
    at: stamp(at), src: R.src };
}
/* HANS getElevatedVolcanoes: an array of the US volcanoes above NORMAL/GREEN. Field names differ between HANS endpoints
   (snake_case here, camelCase elsewhere), so both are read. */
const pick = (o, ks) => { for (const k of ks) if (o[k] != null && o[k] !== "") return o[k]; return null; };
function hansTime(s) { if (!s) return NaN; if (typeof s === "number") return s < 1e12 ? s * 1e3 : s; s = String(s).trim(); return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(" ", "T") : s.replace(" ", "T") + "Z"); }
/** → {level, code, asOf} for Kīlauea (+ maunaloa {level, code}). A volcano missing from a good list is at NORMAL/GREEN. */
function parseVolcano(arr, fetchedMs) {
  if (!Array.isArray(arr)) throw new Error("not a list");
  const find = n => arr.find(x => plain(pick(x, ["volcano_name", "volcanoName", "name", "vName"]) || "").toLowerCase() === n);
  const one = x => x ? { level: String(pick(x, ["alert_level", "alertLevel"]) || "").toUpperCase() || null, code: String(pick(x, ["color_code", "colorCode"]) || "").toUpperCase() || null,
    t: hansTime(pick(x, ["sent_unixtime", "sent_utc", "sentUtc"])) } : { level: "NORMAL", code: "GREEN", t: NaN };
  const k = one(find("kilauea")), m = one(find("mauna loa"));
  const v = { level: k.level, code: k.code,
    asOf: isNaN(k.t) ? `USGS alert level list read ${stamp(fetchedMs)} HST` : `USGS notice ${stamp(k.t)} HST`,
    maunaloa: { level: m.level, code: m.code } };
  return v;
}
const AQI_WORDS = [[50, "Good"], [100, "Moderate"], [150, "Unhealthy for Sensitive Groups"], [200, "Unhealthy"], [300, "Very Unhealthy"], [Infinity, "Hazardous"]];
/** Open-Meteo air-quality "current" → latest.json's air shape. current.time is local to utc_offset_seconds (GMT by default). */
function parseAir(json) {
  if (Array.isArray(json)) json = json[0];
  const c = json && json.current, u = json && json.current_units || {};
  if (!c || typeof c.us_aqi !== "number") throw new Error("no US AQI in the answer");
  const t = Date.parse(c.time + "Z") - (json.utc_offset_seconds || 0) * 1e3;
  const aqi = Math.round(c.us_aqi), sub = [["PM2.5", c.us_aqi_pm2_5], ["SO2", c.us_aqi_sulphur_dioxide]].filter(x => typeof x[1] === "number");
  const a = { aqi, word: AQI_WORDS.find(w => aqi <= w[0])[1] };
  if (sub.length) a.main = sub.sort((x, y) => y[1] - x[1])[0][0];
  if (typeof c.sulphur_dioxide === "number") a.so2 = `${Math.round(c.sulphur_dioxide * 10) / 10} ${u.sulphur_dioxide || "µg/m³"}`;
  if (!isNaN(t)) a.at = stamp(t, true);
  a.where = AIR_AT.where;
  a.src = "https://open-meteo.com/en/docs/air-quality-api";
  a.note = "Open-Meteo model estimate (CAMS), not a monitor reading; it can miss vog from Kīlauea.";
  return a;
}
/** The multi-point answer (an array in AIR_PTS order) → one reading per point that answered, with where it is. */
function parseAirs(json) {
  if (!Array.isArray(json) || json.length !== AIR_PTS.length) return [];
  const out = [];
  json.forEach((j, i) => { try { const a = parseAir(j), p = AIR_PTS[i]; a.where = `${p[2]} (model estimate)`; a.lat = p[0]; a.lon = p[1]; a.model = true; out.push(a); } catch (e) { /* that point skipped */ } });
  return out;
}
/** Open-Meteo forecast with hourly uv_index for the UV_AT points (an array of answers, or one for one point) →
    { at, src, note, pts: { east: { where, days: { "Mon Dec 14": { max, word, from, to } } } } }.
    from/to: local hours (0–24) when the UV index is 6 or more (high and up); uv_index is the mean over the hour before its time. */
function parseUv(json, fetchedMs) {
  const L = Array.isArray(json) ? json : [json];
  if (L.length !== UV_AT.length) throw new Error(`expected ${UV_AT.length} places, got ${L.length}`);
  const pts = {};
  L.forEach((j, i) => {
    const h = j && j.hourly, [k, , , where] = UV_AT[i];
    if (!h || !Array.isArray(h.time) || !Array.isArray(h.uv_index)) throw new Error("no hourly UV index in the answer");
    const days = {};
    h.time.forEach((t, n) => {
      const v = h.uv_index[n]; if (typeof v !== "number") return;
      const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):/.exec(String(t)); if (!m) return;
      let hr = +m[4], dms = Date.UTC(+m[1], +m[2] - 1, +m[3], 12) - HST;
      if (hr === 0) { hr = 24; dms -= 24 * HR; } // midnight's value is the hour before it, on the day before
      const lab = dateLabel(dms), D = days[lab] || (days[lab] = { max: 0 });
      const u = Math.round(v * 10) / 10; if (u > D.max) D.max = u;
      if (u >= 6) { if (D.from == null || hr - 1 < D.from) D.from = hr - 1; if (D.to == null || hr > D.to) D.to = hr; }
    });
    for (const lab in days) { const D = days[lab]; D.max = Math.round(D.max); D.word = UV_WORDS.find(w => D.max <= w[0])[1]; }
    pts[k] = { where, days };
  });
  const a = { pts, src: "https://open-meteo.com/en/docs", note: "Open-Meteo model forecast of the UV index, not a measurement." };
  if (fetchedMs) a.at = stamp(fetchedMs, true);
  return a;
}
/** World Air Quality Index feeds (a token each person gets for free) → the same air shape. Its aqi is the US AQI from a
    monitor's latest hourly reading, not a model. Dec 14: the island's monitors, found by asking for the one nearest each of
    these places (the service answers with its nearest station); the app shows the one nearest the part of the island in view. */
const WAQI_POINTS = [["hilo", 19.7241, -155.0868], ["mtview", 19.556, -155.108], ["pahoa", 19.4961, -154.945], ["volcano", 19.429, -155.234],
  ["pahala", 19.202, -155.479], ["oceanview", 19.104, -155.768], ["captaincook", 19.497, -155.9217], ["kona", 19.64, -155.9969],
  ["waikoloa", 19.93, -155.79], ["waimea", 20.02, -155.67]];
function parseWaqi(json) {
  if (!json || json.status !== "ok" || !json.data || typeof json.data !== "object") {
    const why = json && typeof json.data === "string" ? json.data.slice(0, 80) : "no reading";
    throw new Error(why);
  }
  const d = json.data, aqi = Math.round(Number(d.aqi));
  if (!isFinite(aqi) || aqi < 0) throw new Error("the monitor gave no AQI");
  const a = { aqi, word: AQI_WORDS.find(w => aqi <= w[0])[1] };
  const dom = { pm25: "PM2.5", pm10: "PM10", so2: "SO2", o3: "O3", no2: "NO2", co: "CO" }[d.dominentpol];
  if (dom) a.main = dom;
  const t = d.time && (Date.parse(d.time.iso) || (typeof d.time.v === "number" ? d.time.v * 1e3 : NaN));
  if (t && !isNaN(t)) a.at = stamp(t, true);
  const c = d.city && typeof d.city === "object" ? d.city : {}, idx = Number(d.idx);
  /* "Hilo, Hawaii, USA" → "Hilo"; plain text only */
  const nm = String(c.name || "").split(",")[0].replace(/[<>&"]/g, "").replace(/_/g, " ").trim().slice(0, 40);
  /* The monitors' own names, in the island's spelling (Dec 14: "Ks Hawaii" is the one at Kamehameha Schools in Keaʻau). */
  const NM = { "ks hawaii": "Keaʻau", "pahala": "Pāhala", "kailua-kona": "Kailua-Kona", "leilani": "Leilani Estates", "kealakekua": "Kealakekua", "honaunau": "Hōnaunau", "keaau": "Keaʻau", "naalehu": "Nāʻālehu", "pahoa": "Pāhoa" };
  const nm2 = NM[nm.toLowerCase()] || nm;
  a.where = nm2 ? `${nm2} monitor` : idx === 5270 ? "Hilo monitor" : "an island monitor";
  if (isFinite(idx)) a.idx = idx;
  if (Array.isArray(c.geo) && isFinite(+c.geo[0]) && isFinite(+c.geo[1])) { a.lat = +c.geo[0]; a.lon = +c.geo[1]; }
  a.src = isFinite(idx) ? `https://aqicn.org/city/@${idx}/` : "https://aqicn.org/map/hawaii/";
  const att = Array.isArray(d.attributions) ? d.attributions.map(x => String((x && x.name) || "").replace(/[<>&"]/g, "").trim()).filter(x => x && !/World Air Quality/i.test(x)).slice(0, 2) : [];
  a.note = `${a.where} reading via the World Air Quality Index Project (aqicn.org)${att.length ? `, from ${att.join(" and ")}` : ""}.`;
  return a;
}

/* ---------- assembling the docs ---------- */

const NO_SURF = { surf: "No surf forecast this far out", surfMax: null, surfNone: true };
function shoreEntry(r, hsa) { return r ? { surf: rangeTxt(r), surfMax: r.hi, hsa: !!hsa, surfNote: "", surfNone: false } : { ...NO_SURF, hsa: !!hsa, surfNote: "" }; }

/** All raw responses → { latest, hourly1, hourly2 } payloads. raw = { now, fc:{id:json}, grid:{id:json}, alerts,
    srf:{text, issued}, tides:{east, west}, river, volcano, air, fetchedAt:{source:ms} }; errors = {source: message}.
    Never throws: each part that can't be built is left out and explained in gaps. */
function buildAll(raw, errors = {}) {
  const now = toMs(raw.now), gaps = [];
  const fa = k => (raw.fetchedAt && raw.fetchedAt[k]) || now;
  const fail = (k, what) => `${what} couldn't be read${errors[k] ? ` (${errors[k]})` : ""}`;
  const safe = (what, f) => { try { return f(); } catch (e) { gaps.push(`${what}: the answer couldn't be read (${e.message}).`); return null; } };

  // Area forecasts (16; hilo feeds days[] instead).
  const areas = {}, upd = [];
  for (const id in AREAS) {
    if (id === "hilo") continue;
    if (!raw.fc || !raw.fc[id]) { gaps.push(`Area forecast ${AREAS[id].short}: ${fail("fc:" + id, "the NWS point forecast")}.`); continue; }
    const a = safe(`Area forecast ${AREAS[id].short}`, () => buildArea(id, raw.fc[id], raw.grid && raw.grid[id]));
    if (!a) continue;
    if (!Object.keys(a.days).length) { gaps.push(`Area forecast ${AREAS[id].short}: NWS gave no usable periods.`); continue; }
    areas[id] = a;
    const u = Date.parse((raw.fc[id].properties || {}).updateTime); if (!isNaN(u)) upd.push(u);
    if (now - u > 24 * HR) gaps.push(`Area forecast ${AREAS[id].short}: NWS served a copy last updated ${stamp(u)} HST, over a day old.`);
  }

  // days[] from Hilo's point forecast (or the next east-side point if Hilo failed).
  const src = DAY_SRC.find(id => raw.fc && raw.fc[id] && Object.keys(safe("Hilo forecast", () => forecastDays(raw.fc[id], raw.grid && raw.grid[id])) || {}).length);
  let days = [], weatherIssued = "";
  if (src) {
    if (src !== "hilo") gaps.push(`Daily forecast: Hilo's NWS point forecast couldn't be read${errors["fc:hilo"] ? ` (${errors["fc:hilo"]})` : ""}, so the island-wide days use the forecast ${AREAS[src].near} instead.`);
    const D = forecastDays(raw.fc[src], raw.grid && raw.grid[src]);
    const V = raw.fc && raw.fc.volcano && src !== "volcano" ? safe("Kīlauea summit forecast", () => forecastDays(raw.fc.volcano, raw.grid && raw.grid.volcano)) || {} : {};
    const first = dateLabel(now), today0 = dayStart(now);
    for (const k of Object.keys(D).filter(k => labelMs(k, now) >= today0).slice(0, 7)) {
      const x = D[k], v = V[k], t0 = labelMs(k, now);
      // "79°F near Hilo, 66°F at Kīlauea's summit": the app shows the part before the first comma as the day's temperature.
      // An evening with only tonight left: "low 66°F near Hilo tonight".
      const hi = x.night ? `${x.hi} ${AREAS[src].near} tonight`
        : `${x.hi.replace(/^high /, "")} ${AREAS[src].near}` + (v && !v.night ? `, ${v.hi.replace(/^high /, "")} at Kīlauea's summit` : "");
      days.push({ key: DOW[hst(t0 + 12 * HR).dow].toLowerCase(), label: k === first ? "Today" : k.split(" ")[0], date: k, rain: x.rain, sky: x.sky,
        hi, wind: x.wind || "No NWS wind forecast for this day", _t0: t0 });
    }
    const u = Date.parse((raw.fc[src].properties || {}).updateTime);
    if (now - u > 24 * HR) gaps.push(`Daily forecast: NWS served a copy last updated ${stamp(u)} HST, over a day old.`);
    weatherIssued = `NWS point forecast for ${src === "hilo" ? "Hilo" : AREAS[src].name}, updated ${isNaN(u) ? "at an unknown time" : stamp(u) + " HST"}`;
  } else gaps.push(`Daily forecast: ${fail("fc:hilo", "no east-side NWS point forecast")}.`);

  // Alerts and the shores they flag.
  let alerts = null;
  if (raw.alerts) alerts = safe("Alerts", () => parseAlerts(raw.alerts, now));
  else gaps.push(`Alerts: ${fail("alerts", "NWS active alerts")}, so none are shown. Check weather.gov/hfo before going in the ocean.`);
  const hsa = surfFlags(alerts || [], days.map(d => ({ k: d.date, t0: d._t0 })));

  // Surf: NWS gives shore heights for about two days; later days say so (surfNone) instead of guessing.
  let srf = {}, surfIssued = "";
  if (raw.srf && raw.srf.text) {
    srf = safe("Surf forecast", () => parseSRF(raw.srf.text, raw.srf.issued)) || {};
    surfIssued = `NWS surf forecast issued ${stamp(raw.srf.issued)} HST`;
    if (!Object.keys(srf).length) gaps.push("Surf: the NWS surf forecast had no Big Island shore heights this time.");
  } else gaps.push(`Surf: ${fail("srf", "the NWS surf forecast")}.`);
  const srfDays = days.filter(d => srf[d.date]).length;
  if (srfDays && srfDays < days.length) gaps.push(`Surf: the NWS surf forecast gives Big Island shore heights for ${srfDays} day${srfDays > 1 ? "s" : ""}; later days have none.`);

  // Tides.
  const tides = {};
  for (const side of ["east", "west"]) {
    if (!raw.tides || !raw.tides[side]) { gaps.push(`Tides: ${fail("tides:" + side, `NOAA's ${TIDE[side].name} predictions`)}.`); continue; }
    tides[side] = safe(`Tides, ${TIDE[side].name}`, () => parseTides(raw.tides[side])) || {};
  }
  const tidesIssued = Object.keys(tides).length ? `NOAA tide predictions for ${Object.keys(tides).map(s => `${TIDE[s].name} (station ${TIDE[s].id})`).join(" and ")}, read ${stamp(Math.max(...Object.keys(tides).map(s => fa("tides:" + s))))} HST` : "";

  for (const d of days) {
    const S = srf[d.date] || {}, H = hsa[d.date] || {}, e = S.east;
    Object.assign(d, e ? { hsa: !!H.east, surf: rangeTxt(e), surfMax: e.hi, surfNote: "", surfEst: false, surfNone: false }
      : { hsa: !!H.east, ...NO_SURF, surfEst: false, surfNote: srf && Object.keys(srf).length ? "The NWS surf forecast doesn't reach this day yet" : "No NWS surf forecast was read" });
    d.west = shoreEntry(S.west, H.west);
    if (tides.west && tides.west[d.date]) d.west.tides = tides.west[d.date];
    d.north = shoreEntry(S.north, H.north);
    d.south = shoreEntry(S.south, H.south);
    if (tides.east && tides.east[d.date]) d.tides = tides.east[d.date];
    delete d._t0;
  }

  // River, volcano, air.
  const rivers = [];
  for (const R of RIVERS) {
    if (!raw.river) { gaps.push(`${R.name}: ${fail("river", "the USGS gauge")}.`); continue; }
    const x = safe(R.name, () => buildRiver(R, parseRiver(raw.river)));
    if (x) rivers.push(x); else gaps.push(`${R.name}: the USGS answer had no current flow and gauge height.`);
  }
  const volcano = raw.volcano ? safe("Kīlauea alert level", () => parseVolcano(raw.volcano, fa("volcano"))) : null;
  if (!raw.volcano) gaps.push(`Kīlauea: ${fail("volcano", "the USGS alert level list")}.`);
  let air = null; const airs = [];
  if (raw.airWaqi) {
    const seen = new Set();
    for (const [k] of WAQI_POINTS) {
      const j = raw.airWaqi[k]; if (j === undefined) continue;
      try { const a = parseWaqi(j); if (a.idx != null && seen.has(a.idx)) continue; if (a.idx != null) seen.add(a.idx); airs.push(a); }
      catch (e) { errors["airWaqi:" + k] = errors["airWaqi:" + k] || e.message; }
    }
    air = airs.find(a => a.idx === 5270) || airs.find(a => /hilo/i.test(a.where)) || airs[0] || null;
    if (!airs.length) { const k = Object.keys(errors).find(x => /^airWaqi/.test(x)); gaps.push(`Air: ${fail(k, "the island's air monitors")}, so the model estimate is shown.`); }
  }
  if (!air && raw.air) { const L = safe("Air quality", () => parseAirs(raw.air)) || []; if (L.length > 1 && /^Hilo/.test(L[0].where)) { air = L[0]; air.where = AIR_AT.where; airs.push(...L); } }
  if (!air) air = raw.air ? safe("Air quality", () => parseAir(raw.air)) : null;
  if (!air && !raw.air) gaps.push(`Air: ${fail("air", "the Open-Meteo air estimate")}.`);
  const uv = raw.uv ? safe("UV index", () => parseUv(raw.uv, fa("uv"))) : null;
  if (!raw.uv) gaps.push(`UV: ${fail("uv", "the Open-Meteo UV forecast")}.`);
  gaps.push(NOTES_GAP);

  const latest = days.length ? {
    asOf: isoHST(now), days,
    ...(weatherIssued ? { weatherIssued } : {}), ...(surfIssued ? { surfIssued } : {}),
    ...(volcano ? { volcano } : {}),
    alerts: (alerts || []).map(a => { const b = { ...a }; delete b._desc; delete b._event; return b; }),
    gaps, sources: SOURCES.map(s => s.slice()),
    ...(tidesIssued ? { tidesIssued } : {}),
    ...(Object.keys(areas).length ? { areas, areaIssued: `NWS point forecasts for ${Object.keys(areas).length} areas, updated ${stamp(Math.min(...upd))} HST` } : {}),
    ...(air ? { air } : {}), ...(airs.length > 1 ? { airs } : {}), ...(rivers.length ? { rivers } : {}), ...(uv ? { uv } : {})
  } : null;
  if (latest && !alerts) delete latest.alerts; // unknown is not the same as "no alerts"

  // Hourly docs.
  const hdoc = keys => {
    const d = { asOf: isoHST(now), issued: "", cols: COLS.slice(), starts: {}, areas: {}, updated: {}, gaps: [] };
    const ups = [];
    for (const k of keys) {
      const g = raw.grid && raw.grid[k];
      if (!g) { d.gaps.push(`${k}: no hour-by-hour forecast this time${errors["grid:" + k] ? ` (${errors["grid:" + k]})` : ""}`); continue; }
      let r;
      try { r = buildHourlyRows(g, now); } catch (e) { d.gaps.push(`${k}: the hour-by-hour forecast couldn't be read`); continue; }
      if (!r.rows.length) { d.gaps.push(`${k}: the NWS grid had no complete hours from now`); continue; }
      if (r.rows.length < HOURS) d.gaps.push(`${k}: the NWS grid gave ${r.rows.length} of ${HOURS} hours`);
      d.starts[k] = isoHST(r.start); d.areas[k] = r.rows;
      const u = Date.parse((g.properties || {}).updateTime);
      if (!isNaN(u)) ups.push([k, u]);
    }
    const n2 = Object.keys(d.areas).length, u0 = ups.length ? Math.min(...ups.map(x => x[1])) : NaN;
    d.issued = n2 ? `NWS hourly forecasts for ${n2} areas, updated ${isNaN(u0) ? "at an unknown time" : stamp(u0) + " HST"}` : "";
    // The app reads updated[area] as that area's own issue time; only areas whose grid is newer than `issued` need one
    // (the app names the areas itself when they share the doc's "for N areas" line).
    for (const [k, u] of ups) if (u !== u0) d.updated[k] = `NWS hourly forecast updated ${stamp(u)} HST`;
    if (!Object.keys(d.updated).length) delete d.updated;
    return d;
  };
  return { latest, hourly1: hdoc(EAST), hourly2: hdoc(WEST) };
}
/* "Mon Dec 14" → ms of local midnight, taking the year from now (and the next year across New Year). */
function labelMs(k, now) {
  const [, mo, d] = k.split(" "), y = hst(now).y, m = MON.indexOf(mo);
  let t = Date.UTC(y, m, +d) - HST;
  if (t < now - 200 * 24 * HR) t = Date.UTC(y + 1, m, +d) - HST;
  return t;
}

/* ---------- Claude notes overlay ---------- */

const VOL_NOTE = ["text", "gas", "now", "ep", "fountaining"];
const parseStamp = (s, y) => { const m = /([A-Z][a-z]{2})\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d\d))?\s*(AM|PM)/.exec(String(s || "")); if (!m) return NaN; let h = +m[3] % 12; if (m[5] === "PM") h += 12; return Date.UTC(y, MON.indexOf(m[1]), +m[2], h, +(m[4] || 0)) - HST; };
/** Overlay Claude's notes (same field names as latest.json) on a phone-built doc. Notes win only for what the phone can't
    fetch: status, cleared, water, volcano narrative, air.plume/so2t, per-day surfNote/volcanoWindow, and surf estimates
    for shores where NWS gave none. Everything measured stays the phone's. Returns a new doc. */
function mergeNotes(doc, notes) {
  if (!doc) return doc;
  const o = JSON.parse(JSON.stringify(doc));
  if (!notes || typeof notes !== "object") return o;
  const n = notes.payload && typeof notes.payload === "object" ? notes.payload : notes;
  for (const k of ["status", "cleared", "water"]) if (n[k] != null) o[k] = JSON.parse(JSON.stringify(n[k]));
  const nv = n.volcano;
  if (nv && typeof nv === "object") {
    const has = VOL_NOTE.some(k => nv[k] != null);
    if (!o.volcano || !o.volcano.level) { // phone couldn't read the level: fall back to the notes' (their asOf shows its age)
      o.volcano = { ...(o.volcano || {}) };
      for (const k of ["level", "code", "asOf"]) if (nv[k] != null) o.volcano[k] = nv[k];
    }
    if (has) {
      for (const k of VOL_NOTE) if (nv[k] != null) o.volcano[k] = nv[k];
      // "Fountaining now" is judged by asOf's age, so the narrative keeps the older of the two times.
      const y = hst(toMs(o.asOf)).y, a = parseStamp(o.volcano.asOf, y), b = parseStamp(nv.asOf, y);
      if (nv.asOf && (isNaN(a) || b < a)) o.volcano.asOf = nv.asOf;
    }
  }
  if (n.air && o.air) for (const k of ["plume", "so2t"]) if (n.air[k] != null) o.air[k] = n.air[k];
  const nd = Array.isArray(n.days) ? n.days : [];
  for (const d of o.days || []) {
    const x = nd.find(z => z && String(z.date).replace(/,/g, "") === d.date);
    if (!x) continue;
    if (typeof x.volcanoWindow === "boolean") d.volcanoWindow = x.volcanoWindow;
    const fill = (dst, src) => {
      if (!dst || !src) return;
      if (typeof src.surfNote === "string") dst.surfNote = src.surfNote;
      if (dst.surfNone === true && typeof src.surfMax === "number" && typeof src.surf === "string") {
        dst.surf = src.surf; dst.surfMax = src.surfMax; dst.surfNone = false; dst.surfEst = src.surfEst !== false;
      }
    };
    fill(d, x);
    for (const s of ["west", "north", "south"]) fill(d[s], x[s]);
  }
  if (Array.isArray(n.gaps)) o.gaps = (o.gaps || []).filter(g => g !== NOTES_GAP).concat(n.gaps.filter(g => typeof g === "string"));
  if (Array.isArray(n.sources)) for (const s of n.sources) if (Array.isArray(s) && !(o.sources || []).some(x => x[1] === s[1])) (o.sources = o.sources || []).push(s);
  if (typeof n.asOf === "string") o.notesAsOf = n.asOf;
  return o;
}

/* ---------- network ---------- */

const URLS = {
  points: a => `${NWS}/points/${a.lat},${a.lon}`,
  alerts: () => `${NWS}/alerts/active?area=HI`,
  srfList: () => `${NWS}/products/types/SRF/locations/HFO`,
  tides: (id, now) => { const p = hst(now); return `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&station=${id}&datum=MLLW&time_zone=lst_ldt&units=english&interval=hilo&format=json&begin_date=${p.y}${pad(p.mo + 1)}${pad(p.d)}&range=168`; },
  riverOgc: site => `https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items?monitoring_location_id=USGS-${site}&f=json`,
  riverOld: site => `https://waterservices.usgs.gov/nwis/iv/?format=json&sites=${site}&parameterCd=00060,00065`,
  volcano: () => "https://volcanoes.usgs.gov/hans-public/api/volcano/getElevatedVolcanoes",
  waqiGeo: (lat, lon, tok) => `https://api.waqi.info/feed/geo:${lat};${lon}/?token=${encodeURIComponent(tok)}`,
  uv: () => `https://api.open-meteo.com/v1/forecast?latitude=${UV_AT.map(p => p[1]).join(",")}&longitude=${UV_AT.map(p => p[2]).join(",")}&hourly=uv_index&timezone=Pacific%2FHonolulu&forecast_days=8`,
  air: () => `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${AIR_PTS.map(p => p[0]).join(",")}&longitude=${AIR_PTS.map(p => p[1]).join(",")}&current=pm2_5,sulphur_dioxide,us_aqi,us_aqi_pm2_5,us_aqi_sulphur_dioxide`
};
const TIMEOUT = { points: 10e3, grid: 20e3, fc: 15e3, alerts: 10e3, srf: 10e3, tides: 10e3, river: 10e3, volcano: 10e3, air: 10e3, waqi: 10e3, uv: 10e3 };

/** fetchAll({fetch, now, cache, timeouts, notes, airKey}) → Promise<{latest, hourly1, hourly2, errors}>. Never rejects.
    fetch: the browser's fetch (injected). No custom headers are sent: browsers forbid User-Agent, and NWS asks browser
    apps not to add one. cache: {get(k), set(k, v)}, sync or async, used only for NWS /points (they don't change). */
async function fetchAll(opt = {}) {
  const F = opt.fetch || (typeof fetch === "function" ? fetch.bind(root) : null);
  const now = toMs(opt.now != null ? opt.now : Date.now()), cache = opt.cache || null, TO = { ...TIMEOUT, ...(opt.timeouts || {}) };
  const errors = {}, raw = { now, fc: {}, grid: {}, fetchedAt: {} };
  const t0 = Date.now(), clk = () => now + (Date.now() - t0); // injected "now" plus real time spent fetching
  let nwsBusy = 0; const nwsQ = [];
  // At most 6 NWS requests in flight: api.weather.gov rate-limits bursts, and 17 points × 2 calls arrive at once otherwise.
  const nwsSlot = () => new Promise(res => { if (nwsBusy < 6) { nwsBusy++; res(); } else nwsQ.push(res); });
  const nwsFree = () => { const n = nwsQ.shift(); if (n) n(); else nwsBusy--; };
  async function get(url, ms, kind) {
    if (!F) throw new Error("no fetch");
    const nws = url.startsWith(NWS);
    if (nws) await nwsSlot();
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    let timer;
    try {
      const r = await Promise.race([
        F(url, ac ? { signal: ac.signal } : undefined),
        new Promise((_, rej) => { timer = setTimeout(() => { rej(new Error(`no answer in ${Math.round(ms / 1e3)} s`)); if (ac) ac.abort(); }, ms); })
      ]);
      if (!r || !r.ok) throw new Error(`HTTP ${r ? r.status : "error"}`);
      return kind === "text" ? await r.text() : await r.json();
    } finally { clearTimeout(timer); if (nws) nwsFree(); }
  }
  // NWS gridpoint and forecast endpoints often answer 500/503 once and then work; one quiet retry for those.
  const get2 = (url, ms) => get(url, ms).catch(e => /HTTP 5/.test(e.message) ? get(url, ms) : Promise.reject(e));
  const run = (key, f) => f().then(v => { raw.fetchedAt[key] = clk(); return v; }, e => { errors[key] = String(e && e.message || e).slice(0, 120); return null; });

  async function point(id) {
    const a = AREAS[id], ck = `nws-points:${a.lat},${a.lon}`;
    let p = null;
    try { p = cache ? await cache.get(ck) : null; } catch (e) { p = null; }
    if (typeof p === "string") try { p = JSON.parse(p); } catch (e) { p = null; }
    if (!p || !p.forecast || !p.forecastGridData) {
      const j = await get(URLS.points(a), TO.points), q = j && j.properties || {};
      if (!q.forecast || !q.forecastGridData) throw new Error("NWS point lookup gave no forecast links");
      p = { forecast: q.forecast, forecastGridData: q.forecastGridData, forecastZone: q.forecastZone || null };
      try { if (cache) await cache.set(ck, p); } catch (e) { /* a full cache only costs a lookup next time */ }
    }
    return p;
  }
  const areaJobs = Object.keys(AREAS).map(async id => {
    let p;
    try { p = await point(id); } catch (e) { const m = String(e.message || e).slice(0, 120); errors["grid:" + id] = errors["fc:" + id] = `point lookup: ${m}`; return; }
    await Promise.all([
      run("grid:" + id, () => get2(p.forecastGridData, TO.grid)).then(v => { if (v) raw.grid[id] = v; }),
      run("fc:" + id, () => get2(p.forecast, TO.fc)).then(v => { if (v) raw.fc[id] = v; })
    ]);
  });
  const srfJob = run("srf", async () => {
    const list = await get(URLS.srfList(), TO.srf), g = (list && list["@graph"]) || [];
    const newest = g.filter(x => x && x["@id"]).sort((a, b) => Date.parse(b.issuanceTime) - Date.parse(a.issuanceTime))[0];
    if (!newest) throw new Error("no surf forecast listed");
    const prod = await get(newest["@id"], TO.srf);
    if (!prod || !prod.productText) throw new Error("empty product");
    return { text: prod.productText, issued: Date.parse(prod.issuanceTime || newest.issuanceTime) };
  }).then(v => { raw.srf = v; });
  const riverJob = run("river", () => get(URLS.riverOgc(RIVERS[0].site), TO.river).then(j => {
    const r = parseRiver(j); if (r.cfs == null || r.ft == null) throw new Error("new USGS service gave no current reading"); return j;
  }).catch(e1 => get(URLS.riverOld(RIVERS[0].site), TO.river).catch(e2 => { throw new Error(`${e1.message}; old service: ${e2.message}`); })))
    .then(v => { raw.river = v; });
  await Promise.all([
    ...areaJobs, srfJob, riverJob,
    run("alerts", () => get(URLS.alerts(), TO.alerts)).then(v => { raw.alerts = v; }),
    run("tides:east", () => get(URLS.tides(TIDE.east.id, now), TO.tides)).then(v => { (raw.tides = raw.tides || {}).east = v; }),
    run("tides:west", () => get(URLS.tides(TIDE.west.id, now), TO.tides)).then(v => { (raw.tides = raw.tides || {}).west = v; }),
    run("volcano", () => get(URLS.volcano(), TO.volcano)).then(v => { raw.volcano = v; }),
    run("air", () => get(URLS.air(), TO.air)).then(v => { raw.air = v; }),
    run("uv", () => get(URLS.uv(), TO.uv)).then(v => { raw.uv = v; }),
    ...(opt.airKey ? (raw.airWaqi = {}, WAQI_POINTS.map(([k, la, lo]) => run("airWaqi:" + k, () => get(URLS.waqiGeo(la, lo, opt.airKey), TO.waqi)).then(v => { if (v != null) raw.airWaqi[k] = v; }))) : [])
  ]);
  raw.now = clk(); // asOf = when the answers were in
  let out;
  try { out = buildAll(raw, errors); } catch (e) { out = { latest: null, hourly1: null, hourly2: null }; errors.build = String(e.message || e); }
  if (out.latest && opt.notes) out.latest = mergeNotes(out.latest, opt.notes);
  return { ...out, errors };
}

const HoloData = { AREAS, EAST, WEST, RIVERS, TIDE, URLS, SOURCES, NOTES_GAP, COLS,
  parseDur, expandLayer, buildHourlyRows, forecastDays, buildArea, parseSRF, parseAlerts, surfFlags, parseTides, parseRiver, buildRiver,
  parseVolcano, parseAir, parseAirs, AIR_PTS, parseWaqi, parseUv, UV_AT, buildAll, mergeNotes, fetchAll, dateLabel, stamp, isoHST };
root.HoloData = HoloData;
if (typeof module === "object" && module.exports) module.exports = HoloData;
})(typeof globalThis !== "undefined" ? globalThis : this);
