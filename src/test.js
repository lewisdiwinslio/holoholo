/* Tests for the phone data layer. node src/test.js  (HTML=path/to/app.html to boot another copy of the app)
   1) parsers, 2) fetchAll against the fixtures with a fake fetch, 3) the docs' shapes against the Claude-built samples,
   4) failures and timeouts, 5) mergeNotes, 6) the real app booted in node with the docs, every main view checked. */
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const H = require("./phone-data.js");
const FX = path.join(__dirname, "fixtures"), fx = n => fs.readFileSync(path.join(FX, n), "utf8");
const SAMPLE = process.env.SAMPLES || "/home/user/dig/dig12/data";
const APP = process.env.HTML || "/home/user/dig/dig15/e.html";
const NOW = Date.parse("2026-12-14T09:00:00-10:00");
let pass = 0, failN = 0;
const ok = (c, msg) => { if (c) pass++; else { failN++; console.log("FAIL", msg); } };
const eq = (a, b, msg) => { try { assert.deepStrictEqual(a, b); pass++; } catch (e) { failN++; console.log("FAIL", msg, "\n  got", JSON.stringify(a).slice(0, 300), "\n  want", JSON.stringify(b).slice(0, 300)); } };
const sec = s => console.log("--", s);

/* ---------- fake fetch over the fixtures ---------- */
const PTS = {}, GRIDXY = {};
for (const id in H.AREAS) { const p = JSON.parse(fx(`nws-points-${id}.json`)).properties; PTS[`${H.AREAS[id].lat},${H.AREAS[id].lon}`] = id; GRIDXY[`${p.gridX},${p.gridY}`] = id; }
function route(url) {
  let m;
  if ((m = /api\.weather\.gov\/points\/([-\d.]+,[-\d.]+)$/.exec(url))) return PTS[m[1]] && `nws-points-${PTS[m[1]]}.json`;
  if ((m = /gridpoints\/HFO\/(\d+,\d+)\/forecast$/.exec(url))) return GRIDXY[m[1]] && `nws-forecast-${GRIDXY[m[1]]}.json`;
  if ((m = /gridpoints\/HFO\/(\d+,\d+)$/.exec(url))) return GRIDXY[m[1]] && `nws-grid-${GRIDXY[m[1]]}.json`;
  if (/alerts\/active\?area=HI$/.test(url)) return "nws-alerts-hi.json";
  if (/products\/types\/SRF\/locations\/HFO$/.test(url)) return "nws-srf-list.json";
  if (/products\/5c1b6f0e-8d2a-4b7c-9e3f-0a1b2c3d4e5f$/.test(url)) return "nws-srf-product.json";
  if ((m = /tidesandcurrents.*station=(\d+).*begin_date=20261214&range=168/.exec(url))) return `noaa-tides-${m[1]}.json`;
  if (/api\.waterdata\.usgs\.gov\/ogcapi\/v0\/collections\/latest-continuous\/items\?monitoring_location_id=USGS-16704000&f=json$/.test(url)) return "usgs-ogc-16704000.json";
  if (/waterservices\.usgs\.gov\/nwis\/iv\/\?format=json&sites=16704000&parameterCd=00060,00065$/.test(url)) return "usgs-nwis-16704000.json";
  if (/hans-public\/api\/volcano\/getElevatedVolcanoes$/.test(url)) return "hans-elevated.json";
  if (/api\.open-meteo\.com\/v1\/forecast\?latitude=19\.72,19\.64,19\.03,19\.82&longitude=-155\.07,-155\.99,-155\.6,-155\.47&hourly=uv_index&/.test(url)) return "openmeteo-uv.json";
  if (/air-quality-api\.open-meteo\.com\/v1\/air-quality\?latitude=19\.705[,\d.-]*&longitude=-155\.08[,\d.-]*&current=/.test(url)) return "openmeteo-air.json";
  return null;
}
function fakeFetch(opt = {}) {
  const calls = [], inits = [];
  const f = (url, init) => {
    calls.push(url); inits.push(init);
    if ((opt.hang || []).some(r => r.test(url))) return new Promise((_, rej) => { if (init && init.signal) init.signal.addEventListener("abort", () => rej(new Error("aborted"))); });
    const bad = (opt.fail || []).find(r => r.test(url));
    const file = route(url), status = bad ? 503 : file ? 200 : 404, body = bad || !file ? '{"status":' + status + "}" : fx(file);
    return Promise.resolve({ ok: status === 200, status, json: async () => JSON.parse(body), text: async () => body });
  };
  return { fetch: f, calls, inits };
}
const memCache = () => { const m = new Map(); return { m, get: k => m.get(k), set: (k, v) => { m.set(k, JSON.stringify(v)); } }; };

/* ---------- the Claude-built sample docs ---------- */
const S = n => JSON.parse(fs.readFileSync(path.join(SAMPLE, n + ".json"), "utf8")).payload;
const SL = S("latest"), SH1 = S("hourly-1"), SH2 = S("hourly-2");
const type = v => v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
const DATE_RE = /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}$/, ISO10 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-10:00$/;
// the app's own atTime() pattern: an issued/at string must carry a time it can age
const AT_RE = /([A-Z][a-z]{2})\s+(\d{1,2}),?\s+(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/;
const TIDE_OK = t => Array.isArray(t) && t.every(x => /^\d{1,2}:\d\d (AM|PM)$/.test(x[0]) && (x[1] === "H" || x[1] === "L") && typeof x[2] === "number");
/* Fields of latest.json that only the Claude notes provide (left out by the phone, merged by mergeNotes). */
const NOTES_ONLY = { top: ["status", "water", "hourly"], day: ["volcanoWindow"], volcano: ["text", "gas", "now", "ep", "fountaining"], air: ["plume", "so2t"] };

async function main() {
  /* 1. parsers */
  sec("parsers");
  eq([H.parseDur("PT1H"), H.parseDur("PT3H"), H.parseDur("P1D"), H.parseDur("P1DT6H"), H.parseDur("P7DT14H"), H.parseDur("PT30M")].map(x => x / 36e5), [1, 3, 24, 30, 182, 0.5], "ISO 8601 durations");
  ok(isNaN(H.parseDur("P")) && isNaN(H.parseDur("")) && isNaN(H.parseDur("PT")) && isNaN(H.parseDur("1H")), "bad durations are NaN");
  const L = H.expandLayer({ uom: "wmoUnit:degC", values: [{ validTime: "2026-12-13T10:00:00+00:00/PT3H", value: 25 }, { validTime: "2026-12-13T13:00:00+00:00/P1DT1H", value: null }] }, "temp");
  eq([...L.entries()], [[Date.parse("2026-12-13T10:00Z"), 77], [Date.parse("2026-12-13T11:00Z"), 77], [Date.parse("2026-12-13T12:00Z"), 77]], "PT3H expands to 3 hourly °F values; null values skipped");
  eq(H.expandLayer({ uom: "wmoUnit:furlongs", values: [{ validTime: "2026-12-13T10:00:00+00:00/PT1H", value: 3 }] }, "speed").size, 0, "unknown unit gives no values");
  eq(H.expandLayer({ uom: "wmoUnit:km_h-1", values: [{ validTime: "2026-12-13T10:00:00+00:00/PT1H", value: 18.52 }] }, "speed").get(Date.parse("2026-12-13T10:00Z")), 12, "10 kt (18.52 km/h) → 12 mph");
  // SRF with Windward/Leeward sections and an evening layout: Tonight, then the next day split AM/PM.
  const row = (a, ...v) => a.padEnd(38) + v.map(x => x.padEnd(12)).join("");
  const head = ["Shores".padEnd(36) + "Tonight".padEnd(18) + "Tuesday", "".padEnd(50) + "AM".padEnd(12) + "PM"];
  const srf2 = H.parseSRF(["Big Island Windward-", "", ...head, "", row("Surf along east facing shores.", "6-8", "5-7", "4-6"),
    "Outlook through Monday December 21: Trades ease Wednesday.", "", "Big Island Leeward-", ...head, row("Surf along west facing shores.", "1-3", "2-4", "6-9"),
    row("Surf along south facing shores.", "1-3", "1-3"), "Oahu-", ...head, row("Surf along east facing shores.", "20-30", "20-30", "20-30")].join("\n"), Date.parse("2026-12-14T15:30:00-10:00"));
  eq(srf2["Mon Dec 14"].east.hi, 8, "SRF evening layout: Tonight → today");
  eq([srf2["Tue Dec 15"].east.lo, srf2["Tue Dec 15"].east.hi], [4, 7], "SRF evening layout: Tuesday AM/PM → Tue");
  eq(srf2["Tue Dec 15"].west.hi, 9, "SRF leeward section read");
  eq(srf2["Tue Dec 15"].south.parts.map(x => x.part), ["in the morning"], "SRF short row (2 of 3 columns) placed by position");
  ok(srf2["Mon Dec 14"].east.hi !== 30, "SRF Oahu section ignored");
  eq(H.parseTides({ predictions: [{ t: "2026-12-18 17:12", v: "-0.032", type: "L" }] }), { "Fri Dec 18": [["5:12 PM", "L", 0]] }, "tide -0.0 → 0, 24 h time → 12 h");
  let threw = false; try { H.parseTides({ error: { message: "No Predictions data was found." } }); } catch (e) { threw = true; } ok(threw, "NOAA error body throws (becomes a gap)");
  eq(H.parseRiver(JSON.parse(fx("usgs-nwis-16704000.json"))).cfs, 482, "old NWIS format read");
  eq(H.parseVolcano([], NOW).level, "NORMAL", "Kīlauea absent from a good elevated list → NORMAL");

  /* 2. fetchAll on the fixtures */
  sec("fetchAll");
  const F1 = fakeFetch(), cache = memCache();
  const R = await H.fetchAll({ fetch: F1.fetch, now: NOW, cache });
  eq(R.errors, {}, "no source errors");
  { const U = R.latest && R.latest.uv, e = U && U.pts.east.days["Mon Dec 14"], m = U && U.pts.summit.days["Mon Dec 14"];
    ok(U && e && e.max === 10 && e.word === "very high" && e.from >= 7 && e.to <= 18, "UV read for the Hilo coast: " + JSON.stringify(e));
    ok(m && m.max === 15 && m.word === "extreme", "UV read for Maunakea's summit");
    ok(R.latest.sources.some(x => /UV index/.test(x[0])), "UV source listed"); }
  ok(R.latest && R.hourly1 && R.hourly2, "three docs built");
  ok(F1.inits.every(i => !i || Object.keys(i).every(k => k === "signal")), "no headers or other request options sent");
  eq(F1.calls.filter(u => /\/points\//.test(u)).length, 17, "17 point lookups the first time");
  eq(cache.m.size, 17, "point lookups cached");
  const F2 = fakeFetch(); await H.fetchAll({ fetch: F2.fetch, now: NOW, cache });
  eq(F2.calls.filter(u => /\/points\//.test(u)).length, 0, "no point lookups with a warm cache");
  ok(F2.calls.length >= 42, "the rest are fetched every time (" + F2.calls.length + " calls)");

  /* 3. shapes against the samples */
  sec("shapes vs. latest.json / hourly-1.json / hourly-2.json");
  const D = R.latest;
  for (const k of Object.keys(SL).filter(k => !NOTES_ONLY.top.includes(k))) { ok(k in D, "latest has " + k); if (k in D) eq(type(D[k]), type(SL[k]), "type of latest." + k); }
  ok(!Object.keys(D).some(k => !(k in SL)), "latest has no fields the app doesn't know: " + Object.keys(D).filter(k => !(k in SL)));
  ok(ISO10.test(D.asOf), "asOf is ISO with -10:00");
  for (const k of ["weatherIssued", "surfIssued", "tidesIssued", "areaIssued"]) ok(AT_RE.test(D[k]), k + " carries a time the app can age: " + D[k]);
  eq(D.days.length, 7, "7 days");
  const sd = SL.days[0];
  D.days.forEach((d, i) => {
    for (const k of Object.keys(sd).filter(k => !NOTES_ONLY.day.includes(k))) ok(k in d && (type(d[k]) === type(sd[k]) || (k === "surfMax" && d.surfNone && d[k] === null)), `days[${i}].${k} present with sample's type`);
    ok(DATE_RE.test(d.date), "date label " + d.date);
    ok(Number.isInteger(d.rain) && d.rain >= 0 && d.rain <= 100, "rain % " + d.rain);
    ok(/^(low )?\d+°F /.test(d.hi), "hi " + d.hi);
    ok(/^(N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW) \d+(–\d+)? mph$/.test(d.wind), "wind " + d.wind);
    ok(d.surfNone ? d.surfMax === null : /^\d+(–\d+)? ft/.test(d.surf) && typeof d.surfMax === "number", "surf " + d.surf);
    for (const s of ["west", "north", "south"]) for (const k of Object.keys(sd[s]).filter(k => k !== "tides")) ok(k in d[s], `days[${i}].${s}.${k}`);
    ok(TIDE_OK(d.tides) && TIDE_OK(d.west.tides), "tides as [\"6:39 AM\",\"H\",2.4]");
    eq(d.key, ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(Date.parse(d.date + " 2026 12:00 GMT-1000")).getUTCDay()], "key");
  });
  eq(D.days.map(d => d.date), ["Mon Dec 14", "Tue Dec 15", "Wed Dec 16", "Thu Dec 17", "Fri Dec 18", "Sat Dec 19", "Sun Dec 20"], "dates from today");
  eq(D.days[0].label, "Today", "today's label");
  const hf = JSON.parse(fx("nws-forecast-hilo.json")).properties.periods;
  eq(D.days[0].rain, hf[0].probabilityOfPrecipitation.value, "days[0].rain is Hilo's Today PoP");
  ok(D.days[0].hi.startsWith(hf[0].temperature + "°F near Hilo, "), "days[0].hi from Hilo's Today high: " + D.days[0].hi);
  eq([D.days[0].surf, D.days[0].surfMax, D.days[0].surfNone, D.days[0].surfEst], ["5–7 ft", 7, false, false], "east surf today from the SRF");
  eq([D.days[1].west.surf, D.days[1].west.surfMax, D.days[1].west.hsa], ["8–12 ft in the afternoon, 4–6 ft in the morning", 12, true], "west surf Tue, with the High Surf Advisory");
  ok(D.days.slice(2).every(d => d.surfNone && d.west.surfNone && d.north.surfNone && d.south.surfNone && d.surfMax === null), "no surf invented past the SRF's two days");
  eq(D.days[2].west.hsa, true, "HSA still flags west shores Wed");
  ok(!D.days.some(d => d.hsa || d.north.hsa), "HSA for other islands' north shores not applied to the Big Island");
  eq(D.days[0].tides, [["6:39 AM", "H", 2.4], ["1:47 PM", "L", 0.7], ["6:21 PM", "H", 1.1], ["11:45 PM", "L", 0.5]], "Hilo tides Mon (same as NOAA's in latest.json)");
  eq(D.days[0].tides, SL.days[1].tides, "Mon tides equal the sample doc's Mon tides");
  eq(D.days[0].west.tides, SL.days[1].west.tides, "Mon Kawaihae tides equal the sample doc's");
  eq(Object.keys(D.areas).sort(), Object.keys(SL.areas).sort(), "the same 16 areas as latest.json");
  for (const k in SL.areas) {
    const a = D.areas[k], s = SL.areas[k]; if (!a) continue;
    eq([a.name, a.short, a.point, a.src], [s.name, s.short, s.point, s.src], `areas.${k} name/short/point/src kept`);
    ok(Object.keys(a.days).every(x => DATE_RE.test(x)) && Object.keys(a.days).length === 7, `areas.${k}.days keyed by date label`);
    for (const x of Object.values(a.days)) ok(Number.isInteger(x.rain) && typeof x.sky === "string" && /^(high|low) \d+°F$/.test(x.hi), `areas.${k} day ${JSON.stringify(x)}`);
  }
  // A PoP the forecast leaves null comes from the grid's hours inside that period.
  const kf = JSON.parse(fx("nws-forecast-kohala.json")).properties.periods.find(p => p.isDaytime && p.probabilityOfPrecipitation.value === null);
  ok(kf && typeof D.areas.kohala.days[H.dateLabel(Date.parse(kf.startTime))].rain === "number", "null PoP filled from the grid (Kohala " + (kf && kf.name) + ")");
  ok(/breezy|windy/i.test(D.areas.kalae.days["Mon Dec 14"].sky), "breezy/windy carried from NWS's detailed text: " + D.areas.kalae.days["Mon Dec 14"].sky);
  eq(Object.keys(D.volcano).sort(), ["asOf", "code", "level", "maunaloa"], "volcano: level/code/asOf only (narrative left to notes)");
  eq([D.volcano.level, D.volcano.code, D.volcano.asOf], ["WATCH", "ORANGE", "USGS notice Mon Dec 14, 8:52 AM HST"], "Kīlauea level from HANS");
  for (const k of Object.keys(SL.air).filter(k => !NOTES_ONLY.air.includes(k))) ok(k in D.air, "air." + k);
  eq([D.air.aqi, D.air.word, D.air.main, D.air.at], [19, "Good", "PM2.5", "Mon Dec 14, 9 AM"], "air from Open-Meteo");
  ok(/Open-Meteo/.test(D.air.src + D.air.note) && /miss vog/.test(D.air.note), "air names Open-Meteo and says it can miss vog");
  eq(Object.keys(D.rivers[0]).sort(), Object.keys(SL.rivers[0]).sort(), "river entry has the sample's fields");
  eq([D.rivers[0].cfs, D.rivers[0].ft, D.rivers[0].pct, D.rivers[0].below, D.rivers[0].at], [482, 5.41, 643, 12.6, "Mon Dec 14, 8:45 AM"], "river values");
  eq(D.alerts.map(a => a.t), ["Small Craft Advisory, Big Island waters", "High Surf Advisory, Kona, Kohala"], "only Big Island alerts kept");
  ok(D.alerts.every(a => typeof a.t === "string" && typeof a.d === "string" && ISO10.test(a.ends)), "alerts {t, d, ends}");
  ok(D.gaps.includes(H.NOTES_GAP), "gaps say what the notes file supplies");
  for (const [doc, s, keys] of [[R.hourly1, SH1, H.EAST], [R.hourly2, SH2, H.WEST]]) {
    for (const k of Object.keys(s)) { ok(k in doc, "hourly has " + k); eq(type(doc[k]), type(s[k]), "hourly type of " + k); }
    eq(doc.cols, s.cols, "hourly cols");
    eq(Object.keys(doc.areas), keys, "hourly areas split as the app's refresh does");
    ok(AT_RE.test(doc.issued) && Object.values(doc.updated || {}).every(x => AT_RE.test(x)), "hourly issue lines carry times");
    for (const k of keys) {
      ok(doc.starts[k] === "2026-12-14T09:00:00-10:00", `starts.${k} is the current hour: ${doc.starts[k]}`);
      const r = doc.areas[k];
      ok(r.length === (k === "saddle" ? r.length : 168) && r.length >= 100, `${k}: ${r.length} rows`);
      ok(r.every(x => x.length === 5 && x.every(Number.isInteger) && x[1] <= 100 && x[2] <= 100 && x[4] < 360 && x[0] > 20 && x[0] < 100), `${k}: rows are 5 whole numbers in range`);
    }
  }
  ok(R.hourly1.areas.saddle.length < 168 && R.hourly1.gaps.some(g => /^saddle: /.test(g)), "a short grid is cut where it ends and noted (saddle " + R.hourly1.areas.saddle.length + " h)");
  const g0 = JSON.parse(fx("nws-grid-hilo.json")).properties;
  eq(R.hourly1.areas.hilo[0][0], Math.round(H.expandLayer(g0.temperature, "temp").get(NOW)), "hilo 9 AM temperature from the grid");

  // Evening: NWS's first period is "Tonight"; today keeps a day entry built from it, and nothing claims a daytime high.
  const rawE = { now: Date.parse("2026-12-14T19:00:00-10:00"), fc: {}, grid: {} };
  for (const id in H.AREAS) { const f = JSON.parse(fx(`nws-forecast-${id}.json`)); f.properties.periods = f.properties.periods.slice(1); rawE.fc[id] = f; rawE.grid[id] = JSON.parse(fx(`nws-grid-${id}.json`)); }
  const E = H.buildAll(rawE);
  eq([E.latest.days[0].date, E.latest.days[0].label], ["Mon Dec 14", "Today"], "evening: today still listed");
  ok(/^low \d+°F near Hilo tonight$/.test(E.latest.days[0].hi) && /^Tonight: /.test(E.latest.days[0].sky), "evening: today's entry is tonight's low: " + E.latest.days[0].hi);
  ok(/^high /.test(E.latest.areas.kona.days["Tue Dec 15"].hi) && /^low /.test(E.latest.areas.kona.days["Mon Dec 14"].hi), "evening: area days use tonight, then highs");
  eq(E.hourly1.starts.hilo, "2026-12-14T19:00:00-10:00", "evening: hourly starts at 7 PM");
  ok(E.latest.days.every(d => d.surfNone) && E.latest.gaps.some(g => /^Surf: /.test(g)), "no surf source: every day says none, and gaps say why");

  /* 4. failures */
  sec("failures and timeouts");
  // kona's grid and hilo's forecast fail (503), the new USGS service and HANS fail, alerts and air never answer
  const konaXY = Object.keys(GRIDXY).find(k => GRIDXY[k] === "kona"), hiloXY = Object.keys(GRIDXY).find(k => GRIDXY[k] === "hilo");
  const F4 = fakeFetch({ fail: [new RegExp(`HFO/${konaXY}$`), new RegExp(`HFO/${hiloXY}/forecast$`), /ogcapi/, /hans-public/], hang: [/alerts\/active/, /air-quality-api\.open-meteo/] });
  const t0 = Date.now();
  /* Air monitor key (Dec 13): with airKey the Hilo monitor wins, any failure falls back to the model estimate, the key never shows. */
  sec("air monitor");
  {
    /* Dec 14: the nearest monitor to each of ten places; same station from two places counted once. */
    const st = (idx, name, lat, lon, aqi) => ({ status: "ok", data: { aqi, idx, dominentpol: "pm25", city: { name, geo: [lat, lon] }, attributions: [{ name: "Hawaii State Department of Health" }, { name: "World Air Quality Index Project" }], time: { s: "2026-12-14 08:00:00", tz: "-10:00", iso: "2026-12-14T08:00:00-10:00" } } });
    const pick = u => { const m = u.match(/geo:([-\d.]+);([-\d.]+)/); const la = +m[1], lo = +m[2]; return lo > -155.5 ? (la > 19.6 ? st(5270, "Hilo, Hawaii, USA", 19.72, -155.08, 12) : st(5269, "Pahala, Hawaii", 19.2, -155.48, 40)) : st(9612, "Kona, Hawaii", 19.5, -155.92, 61); };
    const wf = body => { const F = fakeFetch(); return { calls: F.calls, fetch: (u, i) => /api\.waqi\.info/.test(u) ? (F.calls.push(u), body === "net" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve({ ok: true, status: 200, json: async () => (body === "geo" ? pick(u) : body) })) : F.fetch(u, i) }; };
    let F = wf("geo"), R = await H.fetchAll({ fetch: F.fetch, now: NOW, cache: memCache(), airKey: "abc123" });
    ok(F.calls.some(u => u === "https://api.waqi.info/feed/geo:19.7241;-155.0868/?token=abc123") && F.calls.filter(u => /waqi/.test(u)).length === 10, "ten nearest-monitor asks: " + F.calls.filter(u => /waqi/.test(u)).length);
    eq([R.latest.air.where, R.latest.air.aqi, R.latest.air.word, R.latest.air.main], ["Hilo monitor", 12, "Good", "PM2.5"], "Hilo reading is the main one");
    eq((R.latest.airs || []).map(a => a.where + " " + a.aqi + " " + a.lat), ["Hilo monitor 12 19.72", "Pāhala monitor 40 19.2", "Kona monitor 61 19.5"], "each monitor once, with where it is");
    ok(/Hawaii State Department of Health/.test(R.latest.air.note) && !/World Air Quality Index Project,/.test(R.latest.air.note.replace(/\(aqicn.org\)/, "")), "credit names the source: " + R.latest.air.note);
    ok(AT_RE.test(R.latest.air.at), "monitor time ages: " + R.latest.air.at);
    ok(!JSON.stringify(R).includes("abc123"), "key not in the docs or errors");
    F = wf({ status: "error", data: "Invalid key" }); R = await H.fetchAll({ fetch: F.fetch, now: NOW, cache: memCache(), airKey: "abc123" });
    ok(R.latest.air.where === "Hilo (model estimate)" && !R.latest.airs, "bad key: model estimate");
    ok((R.latest.gaps || []).some(g => /air monitors couldn't be read \(Invalid key\)/.test(g)), "bad key: gap says why");
    F = wf("net"); R = await H.fetchAll({ fetch: F.fetch, now: NOW, cache: memCache(), airKey: "abc123" });
    ok(R.latest.air.where === "Hilo (model estimate)" && !JSON.stringify(R).includes("abc123"), "offline monitor: model estimate, key hidden");
    F = wf("geo"); R = await H.fetchAll({ fetch: F.fetch, now: NOW, cache: memCache() });
    ok(!F.calls.some(u => /waqi/.test(u)) && !(R.latest.gaps || []).some(g => /monitor/.test(g)), "no key: monitor never asked, no gap");
  }
  /* Dec 15: the model is read at a point in each part of the island; Hilo stays latest.air. */
  sec("air model by region");
  {
    const one = JSON.parse(fx("openmeteo-air.json")), arr = H.AIR_PTS.map((p, i) => ({ ...one, current: { ...one.current, us_aqi: 10 + i * 10 } }));
    const F0 = fakeFetch(), F = { fetch: (u, i) => /air-quality-api/.test(u) ? (F0.calls.push(u), Promise.resolve({ ok: true, status: 200, json: async () => arr })) : F0.fetch(u, i) };
    const R = await H.fetchAll({ fetch: F.fetch, now: NOW, cache: memCache() });
    ok(F0.calls.some(u => new RegExp("latitude=" + H.AIR_PTS.map(p => p[0]).join(",").replace(/\./g, "\\.") + "&").test(u)), "one ask for every point");
    eq([R.latest.air.where, R.latest.air.aqi], ["Hilo (model estimate)", 10], "Hilo is still the main reading");
    eq((R.latest.airs || []).map(a => a.where.replace(/ \(model estimate\)$/, "") + " " + a.aqi + (a.model ? " m" : "")), H.AIR_PTS.map((p, i) => p[2] + " " + (10 + i * 10) + " m"), "each place, marked as model");
    ok(R.latest.airs.every(a => typeof a.lat === "number" && typeof a.lon === "number"), "each has where it is");
    eq(H.parseAirs([arr[0]]), [], "a short answer is not used as regions");
  }
  const R4 = await H.fetchAll({ fetch: F4.fetch, now: NOW, cache, timeouts: { alerts: 60, air: 60 } });
  ok(Date.now() - t0 < 3000, "hung sources give up at their timeout (" + (Date.now() - t0) + " ms)");
  eq(Object.keys(R4.errors).sort(), ["air", "alerts", "fc:hilo", "grid:kona", "volcano"], "errors recorded per source");
  ok(/no answer in/.test(R4.errors.alerts) && /HTTP 503/.test(R4.errors["grid:kona"]), "error texts: " + JSON.stringify(R4.errors));
  ok(R4.latest && R4.latest.days.length === 7, "latest still built");
  ok(/on Hilo's north coast/.test(R4.latest.days[0].hi) && R4.latest.gaps.some(g => /Hilo's NWS point forecast couldn't be read/.test(g)), "days[] fall back to the north-coast forecast and say so");
  ok(!("alerts" in R4.latest) && R4.latest.gaps.some(g => /^Alerts: /.test(g)), "unknown alerts are left out (not shown as none) and noted");
  ok(!("air" in R4.latest) && !("volcano" in R4.latest), "air and volcano left out when unread");
  eq(R4.latest.rivers[0].cfs, 482, "river read from the old USGS service when the new one fails");
  ok(!R4.hourly2.areas.kona && R4.hourly2.gaps.some(g => /^kona: /.test(g)), "kona hourly left out, gap in hrGap's 'area: text' form");
  ok(R4.latest.areas.kona && R4.latest.areas.kona.days, "kona's area forecast still built from its /forecast");
  eq(F4.calls.filter(u => new RegExp(`HFO/${konaXY}$`).test(u)).length, 2, "one retry on an NWS 5xx");
  const R5 = await H.fetchAll({ fetch: () => Promise.reject(new TypeError("Failed to fetch")), now: NOW, cache: null });
  ok(R5.latest === null && Object.keys(R5.hourly1.areas).length === 0 && Object.keys(R5.errors).length >= 20, "everything down: no throw, null latest, empty hourly docs");
  const R6 = await H.fetchAll({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ junk: true }), text: async () => "junk" }), now: NOW, cache: { get() { throw new Error("x"); }, set() { throw new Error("quota"); } } });
  ok(R6 && R6.latest === null, "junk answers and a broken cache: no throw");

  /* 5. mergeNotes */
  sec("mergeNotes");
  const notes = JSON.parse(JSON.stringify(SL)); notes.volcano.level = "ADVISORY"; notes.air.aqi = 99;
  const before = JSON.stringify(D), M = H.mergeNotes(D, notes);
  ok(JSON.stringify(D) === before, "input doc untouched");
  eq(M.status, SL.status, "status from notes"); eq(M.water, SL.water, "water from notes");
  eq([M.volcano.level, M.volcano.code], ["WATCH", "ORANGE"], "volcano level/code stay the phone's");
  eq(M.volcano.text, SL.volcano.text, "volcano text from notes"); eq(M.volcano.fountaining, false, "fountaining from notes");
  eq(M.volcano.asOf, SL.volcano.asOf, "volcano asOf: the older (narrative) time, so 'fountaining now' ages correctly");
  eq([M.air.aqi, M.air.plume], [19, SL.air.plume], "air reading stays the phone's, plume from notes");
  const mon = M.days.find(d => d.date === "Mon Dec 14"), wed = M.days.find(d => d.date === "Wed Dec 16");
  eq([mon.surf, mon.surfMax, mon.surfNote], ["5–7 ft", 7, SL.days[1].surfNote], "NWS surf kept, the notes' surfNote added");
  eq([wed.surf, wed.surfMax, wed.surfEst, wed.surfNone], [SL.days[3].surf, 6, true, false], "notes' estimate fills a day NWS doesn't reach, marked surfEst");
  eq(wed.volcanoWindow, SL.days[3].volcanoWindow, "volcanoWindow from notes");
  eq(mon.west.surfNote, SL.days[1].west.surfNote, "west surfNote from notes");
  eq(mon.rain, D.days[0].rain, "rain stays the phone's");
  ok(!M.gaps.includes(H.NOTES_GAP) && SL.gaps.every(g => M.gaps.includes(g)), "notes' gaps replace the 'not in this refresh' line");
  eq(H.mergeNotes(D, null).status, undefined, "no notes: nothing added");
  const noVol = JSON.parse(JSON.stringify(D)); delete noVol.volcano;
  eq(H.mergeNotes(noVol, notes).volcano.level, "ADVISORY", "phone couldn't read the level: the notes' level, with its own asOf");

  /* 6. the real app */
  sec("app (" + path.basename(APP) + ") booted with the phone docs");
  const scen = { "phone docs": [R.latest, R.hourly1, R.hourly2], "evening, no surf/tides/air": [E.latest, E.hourly1, E.hourly2], "phone + notes": [M, R.hourly1, R.hourly2], "degraded": [R4.latest, R4.hourly1, R4.hourly2] };
  for (const [name, [L1, h1, h2]] of Object.entries(scen)) await appSweep(name, L1, h1, h2);

  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
}

/* Boot the app the way dig13/bugs/s/hb.js does (fake DOM, fixed clock, own storage), feed the docs through onLatest/onHourly,
   then render every base × region × day like dig5/tsweep.js and look for broken text in the main views. */
const BAD = ["undefined", "NaN", "Infinity", "null%", "[object", "null min"];
const txt = s => String(s).replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<\/(li|p|div|h2|h3|button|section)>/g, "\n").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
let JS = null;
function boot(nowIso) {
  if (!JS) {
    const html = fs.readFileSync(APP, "utf8");
    JS = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n")
      .replace(/\}\s*$/, ";global.__r={render,getC:()=>C,setDay:n=>{day=n},F:x=>eval(x)};}");
  }
  global.__eager = true; global.setInterval = () => 0; global.setTimeout = () => 0; global.clearTimeout = () => 0; global.requestAnimationFrame = () => 0;
  const els = {}, store = {};
  const el = id => ({ id, innerHTML: "", textContent: "", hidden: false, disabled: false, className: "", style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    _L: {}, addEventListener(t, f) { this._L[t] = f; }, setAttribute(k, v) { this["@" + k] = v; }, scrollIntoView() {}, querySelectorAll: () => [], querySelector: () => null,
    getBoundingClientRect: () => ({ width: 360, height: 200, top: 0, bottom: 0 }), parentElement: { getBoundingClientRect: () => ({ width: 360, height: 200 }), classList: { toggle() {} }, dataset: {} }, dataset: {} });
  global.document = { getElementById: id => els[id] || (els[id] = el(id)), querySelectorAll: () => [], querySelector: q => /\.bul:not/.test(q) ? null : el(), addEventListener() {},
    createTreeWalker() { return { nextNode: () => false }; }, body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} } }, documentElement: { classList: { toggle() {}, add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } } };
  global.window = global; global.scrollTo = () => 0; global.matchMedia = () => ({ matches: false }); global.innerWidth = 360; global.innerHeight = 740;
  global.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem(k) { delete store[k]; } };
  const RD = global.__RealDate || (global.__RealDate = Date), T = RD.parse(nowIso);
  global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
  eval(JS);
  return { R: global.__r, els };
}
const isoPlus = (iso, min) => new (global.__RealDate || Date)(Date.parse(iso) + min * 6e4 - 36e6).toISOString().slice(0, 19) + "-10:00";
async function appSweep(name, L1, h1, h2) {
  const errs = new Set(), bad = new Set();
  const tr = (l, f) => { try { return f(); } catch (e) { errs.add(`${l}: ${e.message} @${(e.stack.split("\n")[1] || "").trim()}`); } };
  const chk = (l, h) => { const s = txt(h); for (const w of BAD) { const i = s.indexOf(w); if (i >= 0) bad.add(`${l} :: ${w} :: ${s.slice(Math.max(0, i - 90), i + 40).replace(/\n/g, " ")}`); } };
  const { R: A, els } = boot(isoPlus(L1.asOf, 5));
  global.__docs = JSON.parse(JSON.stringify([L1, h1, h2]));
  const acc = tr("onLatest", () => A.F("onLatest(__docs[0])"));
  tr("onHourly", () => { A.F('onHourly("conditions/hourly-1",__docs[1])'); A.F('onHourly("conditions/hourly-2",__docs[2])'); });
  ok(acc === true, `${name}: onLatest accepts the doc`);
  const C = A.getC();
  ok(C.asOf === L1.asOf, `${name}: app now shows the phone doc (asOf ${C.asOf})`);
  const hs = { ...h1.starts, ...h2.starts }, hk = Object.keys((C.hourly || {}).areas || {}).filter(k => hs[k] && C.hourly.starts[k] === hs[k]);
  ok(hk.length === Object.keys(h1.areas).length + Object.keys(h2.areas).length, `${name}: hourly rows taken for ${hk.length} areas`);
  const bases = A.F("Object.keys(BASE_RG)"), regs = A.F("REGIONS.map(r=>r[0])");
  for (const b of bases) {
    A.F(`setBase(${JSON.stringify(b)})`);
    for (const rg of b === "keaau" ? ["auto", ...regs] : ["auto"]) {
      if (rg !== "auto") A.F(`RG=${JSON.stringify(rg)}`);
      for (const d of [0, 1, 3, 6]) {
        A.setDay(d); A.F("planMode=null"); tr(`render ${b} ${rg} d${d}`, () => A.render());
        for (const k of ["best", "list", "map", "dayall", "tiles", "talerts", "next", "gaps", "filt", "alerts"]) if (els[k]) chk(`${b}/${rg}/d${d}/${k}`, els[k].innerHTML || "");
        if (d === 0) { tr(`bulletins ${b}`, () => chk(`${b}/${rg}/bulletins`, A.F("bulletinsHtml()"))); A.F('planMode="full"'); tr(`plan ${b}`, () => chk(`${b}/${rg}/plan`, A.F("planHtml()"))); A.F("planMode=null"); }
      }
    }
  }
  tr("sheet", () => chk("sheet abay", A.F('sheetHTML("abay")')));
  ok(errs.size === 0, `${name}: no thrown errors (${errs.size})`); [...errs].slice(0, 8).forEach(e => console.log("   ", e));
  ok(bad.size === 0, `${name}: no undefined/NaN/Infinity in best, list, map, dayall, tiles, bulletins (${bad.size})`); [...bad].slice(0, 12).forEach(e => console.log("   ", e));
  console.log(`   ${name}: ${bases.length} bases, ${regs.length} regions, 4 days rendered; ${errs.size} errors, ${bad.size} bad strings`);
}

main().catch(e => { console.log("FAIL test crashed:", e.stack); process.exit(1); });
