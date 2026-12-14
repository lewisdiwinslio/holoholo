/* Writes the NWS point, gridpoint and forecast fixtures for the 17 areas (51 files), in the documented api.weather.gov
   shapes, from a small mid-December 2026 scenario: moderate to fresh trades Mon–Tue with windward showers, trades easing
   Wed, light land and sea breezes Thu, light southeasterlies Fri, trades back Sat–Sun. The other fixtures (alerts, surf,
   tides, USGS, HANS, Open-Meteo) are written by hand next to this file.
   Run: node src/fixtures/make.js   (deterministic; no network) */
const fs = require("fs"), path = require("path");
const H = require("../phone-data.js");
const OUT = __dirname, HR = 36e5;
const ISSUE = Date.parse("2026-12-14T17:19:06Z");   // 7:19 AM HST grid update
const GEN = Date.parse("2026-12-14T18:58:41Z");     // forecast generated 8:58 AM HST
const NOW = Date.parse("2026-12-14T19:00:00Z");     // first forecast period starts 9 AM HST
const G0 = Date.parse("2026-12-14T11:00:00Z");      // grid starts 1 AM HST
const G1 = Date.parse("2026-12-22T00:00:00Z");      // and runs to 2 PM HST Dec 21
// id: [elev m, tmax F, tmin F, pop day, pop night, sky, wind kt, trade dir deg, leeward?, zone]
const CLIM = {
  hilo: [12, 79, 66, 45, 60, 65, 8, 50, 0, "HIZ053"], puna: [52, 79, 67, 45, 55, 60, 10, 60, 0, "HIZ053"],
  volcano: [1100, 66, 52, 50, 60, 75, 7, 70, 0, "HIZ054"], mountain: [2960, 51, 34, 10, 5, 25, 13, 70, 0, "HIZ056"],
  north: [122, 78, 66, 55, 65, 70, 9, 40, 0, "HIZ053"], hamakua: [670, 71, 60, 40, 50, 60, 11, 60, 0, "HIZ052"],
  saddle: [1615, 62, 45, 20, 20, 40, 9, 80, 0, "HIZ056"], secoast: [15, 80, 68, 30, 40, 50, 15, 70, 0, "HIZ054"],
  kau: [10, 81, 66, 20, 20, 30, 12, 60, 0, "HIZ055"], kahuku: [880, 72, 57, 10, 10, 25, 14, 60, 0, "HIZ055"],
  kalae: [60, 79, 69, 10, 10, 25, 20, 70, 0, "HIZ055"], kona: [10, 81, 68, 10, 10, 30, 6, 270, 1, "HIZ050"],
  konaup: [430, 75, 62, 20, 10, 45, 4, 250, 1, "HIZ050"], kohala: [20, 82, 68, 5, 5, 15, 11, 60, 0, "HIZ051"],
  nkohala: [150, 79, 68, 35, 45, 50, 17, 60, 0, "HIZ051"], waimea: [820, 72, 58, 35, 40, 55, 17, 60, 0, "HIZ052"],
  skona: [20, 80, 66, 10, 10, 30, 5, 270, 1, "HIZ050"]
};
const RAINF = [1.25, 1.0, 0.7, 0.55, 0.8, 0.7, 0.65, 0.7]; // per local day from Mon Dec 14
const WINDF = [1.2, 1.1, 0.85, 0.6, 0.65, 0.95, 1.0, 1.0];
const DIRSHIFT = [0, 0, 10, 40, 80, 0, 0, 0];             // Fri swings trades toward the southeast
const loc = t => new Date(t - 10 * HR);
const dayIdx = t => Math.floor((t - Date.parse("2026-12-14T10:00:00Z")) / (24 * HR));
const iso = t => new Date(t).toISOString().replace(".000Z", "+00:00");
const dur = n => { const d = Math.floor(n / 24), h = n % 24; return "P" + (d ? d + "D" : "") + (h ? "T" + h + "H" : ""); };
const rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function rle(fn, step = 1) { // hourly values → NWS-style [{validTime:"start/PTnH", value}] merging equal neighbours
  const out = []; let cur = null;
  for (let t = G0; t < G1; t += HR) {
    const v = fn(t);
    if (cur && cur.v === v) { cur.n++; continue; }
    if (cur) out.push({ validTime: `${iso(cur.t)}/${dur(cur.n)}`, value: cur.v });
    cur = { t, v, n: 1 };
  }
  out.push({ validTime: `${iso(cur.t)}/${dur(cur.n)}`, value: cur.v });
  return out;
}
const COMP = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const WORDS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const off = t => { const d = loc(t); return `${d.toISOString().slice(0, 19)}-10:00`; };
let seed = 7;
for (const id of Object.keys(H.AREAS)) {
  const A = H.AREAS[id], [elev, tx, tn, pd, pn, sk, wk, wd, lee, zone] = CLIM[id], R = rnd(++seed * 7919);
  const jit = {}; const J = (k, a) => (jit[k] = jit[k] != null ? jit[k] : (R() - 0.5) * a);
  const end = id === "saddle" ? Date.parse("2026-12-20T06:00:00Z") : G1; // one area's grid ends early, as real grids sometimes do
  const tF = t => { const h = loc(t).getUTCHours(), di = dayIdx(t), c = (1 - Math.cos((h - 4) / 24 * 2 * Math.PI + (h > 14 ? 0.6 : 0))) / 2;
    return tn + (tx - tn) * c + J("t" + di, 3) - (RAINF[di] > 1 ? 1 : 0); };
  const blk = t => Math.floor((t - G0) / (3 * HR));
  const popF = t => { const h = loc(t).getUTCHours(), di = dayIdx(t), b = lee ? (h >= 12 && h < 19 ? pd * 1.6 : pn) : (h < 9 || h >= 19 ? pn : pd);
    return Math.round(clamp(b * RAINF[di] + J("p" + blk(t), 10), 0, 100) / 5) * 5; };
  const skyF = t => { const h = loc(t).getUTCHours(), di = dayIdx(t), b = lee ? (h >= 12 && h < 19 ? sk + 25 : sk - 5) : sk;
    return Math.round(clamp(b * (0.6 + 0.4 * RAINF[di]) + J("s" + blk(t), 14), 0, 100)); };
  const ktF = t => { const di = dayIdx(t), h = loc(t).getUTCHours(), dn = lee ? (h >= 10 && h < 18 ? 1.3 : 0.7) : (h >= 10 && h < 18 ? 1.1 : 0.9);
    return Math.max(1, Math.round(wk * WINDF[di] * dn + J("w" + blk(t), 3))); };
  const dirF = t => { const di = dayIdx(t), h = loc(t).getUTCHours();
    const d = lee ? (h >= 10 && h < 18 ? wd : (wd + 180) % 360) : wd + DIRSHIFT[di];
    return Math.round((d + J("d" + blk(t), 30) + 360) % 360 / 10) * 10; };
  const cut = fn => t => t < end ? fn(t) : null;
  const vals = (fn) => rle(cut(fn)).filter(v => v.value !== null);
  const gx = Math.round((A.lon + 156.2) * 44), gy = Math.round((A.lat - 18.8) * 44);
  const base = `https://api.weather.gov/gridpoints/HFO/${gx},${gy}`;
  const poly = { type: "Polygon", coordinates: [[[A.lon - 0.011, A.lat - 0.012], [A.lon - 0.012, A.lat + 0.011], [A.lon + 0.012, A.lat + 0.012], [A.lon + 0.011, A.lat - 0.011], [A.lon - 0.011, A.lat - 0.012]]] };
  const point = {
    "@context": ["https://geojson.org/geojson-ld/geojson-context.jsonld", { "@version": "1.1", wx: "https://api.weather.gov/ontology#", s: "https://schema.org/", geo: "http://www.opengis.net/ont/geosparql#", unit: "http://codes.wmo.int/common/unit/", "@vocab": "https://api.weather.gov/ontology#" }],
    id: `https://api.weather.gov/points/${A.lat},${A.lon}`, type: "Feature", geometry: { type: "Point", coordinates: [A.lon, A.lat] },
    properties: { "@id": `https://api.weather.gov/points/${A.lat},${A.lon}`, "@type": "wx:Point", cwa: "HFO", type: "land",
      forecastOffice: "https://api.weather.gov/offices/HFO", gridId: "HFO", gridX: gx, gridY: gy,
      forecast: `${base}/forecast`, forecastHourly: `${base}/forecast/hourly`, forecastGridData: base,
      observationStations: `${base}/stations`,
      relativeLocation: { type: "Feature", geometry: { type: "Point", coordinates: [A.lon + 0.01, A.lat + 0.01] }, properties: { city: "", state: "HI", distance: { unitCode: "wmoUnit:m", value: 1520.3 }, bearing: { unitCode: "wmoUnit:degree_(angle)", value: 210 } } },
      forecastZone: `https://api.weather.gov/zones/forecast/${zone}`, county: "https://api.weather.gov/zones/county/HIC001",
      fireWeatherZone: `https://api.weather.gov/zones/fire/${zone}`, timeZone: "Pacific/Honolulu", radarStation: lee ? "PHKM" : "PHWA" }
  };
  const C = f => (f - 32) * 5 / 9;
  const grid = {
    "@context": point["@context"], id: base, type: "Feature", geometry: poly,
    properties: { "@id": base, "@type": "wx:Gridpoint", updateTime: iso(ISSUE), validTimes: `${iso(G0)}/P7DT13H`,
      elevation: { unitCode: "wmoUnit:m", value: elev }, forecastOffice: "https://api.weather.gov/offices/HFO", gridId: "HFO", gridX: String(gx), gridY: String(gy),
      temperature: { uom: "wmoUnit:degC", values: vals(t => C(Math.round(tF(t)))) },
      maxTemperature: { uom: "wmoUnit:degC", values: [] }, minTemperature: { uom: "wmoUnit:degC", values: [] },
      skyCover: { uom: "wmoUnit:percent", values: vals(skyF) },
      windDirection: { uom: "wmoUnit:degree_(angle)", values: vals(dirF) },
      windSpeed: { uom: "wmoUnit:km_h-1", values: vals(t => Math.round(ktF(t) * 1.852 * 1000) / 1000) },
      windGust: { uom: "wmoUnit:km_h-1", values: vals(t => Math.round((ktF(t) + 7) * 1.852 * 1000) / 1000) },
      probabilityOfPrecipitation: { uom: "wmoUnit:percent", values: vals(popF) },
      quantitativePrecipitation: { uom: "wmoUnit:mm", values: vals(t => Math.round(popF(t) / 100 * (lee ? 0.5 : 2) * 10) / 10) }
    }
  };
  // daily max/min layers as NWS lays them out (13 h windows)
  for (let d = 0; d < 8; d++) {
    const d0 = Date.parse("2026-12-14T10:00:00Z") + d * 24 * HR;
    if (d0 + 6 * HR >= G0 && d0 + 19 * HR <= end) grid.properties.maxTemperature.values.push({ validTime: `${iso(d0 + 6 * HR)}/PT13H`, value: C(tx + Math.round(J("t" + d, 3))) });
    if (d0 + 18 * HR <= end) grid.properties.minTemperature.values.push({ validTime: `${iso(d0 + 18 * HR)}/PT14H`, value: C(tn + Math.round(J("t" + (d + 1), 3))) });
  }
  // 14 twelve-hour periods: "Today" from 9 AM, then night/day pairs.
  const periods = [];
  let s = NOW, n = 1, day = true;
  while (periods.length < 14) {
    const ld = loc(s), e = Date.parse(ld.toISOString().slice(0, 10) + "T00:00:00Z") + 10 * HR + (day ? 18 : 30) * HR;
    const hrs = []; for (let t = s; t < e; t += HR) hrs.push(t);
    const temps = hrs.map(tF), pops = hrs.map(popF), skies = hrs.map(skyF), kts = hrs.map(ktF), dirs = hrs.map(dirF);
    const T = Math.round(day ? Math.max(...temps) : Math.min(...temps));
    const pop = Math.round(Math.max(...pops) / 10) * 10, skyAvg = skies.reduce((a, b) => a + b, 0) / skies.length;
    const mph = kts.map(k => Math.round(k * 1.15078)), lo = Math.min(...mph), hi = Math.max(...mph);
    const dirAvg = Math.round(Math.atan2(dirs.reduce((a, d) => a + Math.sin(d * Math.PI / 180), 0), dirs.reduce((a, d) => a + Math.cos(d * Math.PI / 180), 0)) * 180 / Math.PI + 360) % 360;
    const comp = COMP[Math.round(dirAvg / 22.5) % 16];
    const skyW = day ? (skyAvg < 25 ? "Sunny" : skyAvg < 50 ? "Mostly Sunny" : skyAvg < 70 ? "Partly Sunny" : "Mostly Cloudy") : (skyAvg < 25 ? "Clear" : skyAvg < 50 ? "Mostly Clear" : skyAvg < 70 ? "Partly Cloudy" : "Mostly Cloudy");
    const cov = pop >= 60 ? "Numerous Rain Showers" : pop >= 30 ? "Scattered Rain Showers" : pop >= 20 ? "Isolated Rain Showers" : "";
    const early = pops.slice(0, Math.ceil(pops.length / 2)).reduce((a, b) => a + b, 0) > pops.slice(Math.ceil(pops.length / 2)).reduce((a, b) => a + b, 0);
    const short = cov ? (pop >= 60 ? cov : early ? `${cov} then ${skyW}` : `${skyW} then ${cov}`) : skyW;
    const wdTxt = { N: "north", NNE: "north northeast", NE: "northeast", ENE: "east northeast", E: "east", ESE: "east southeast", SE: "southeast", SSE: "south southeast", S: "south", SSW: "south southwest", SW: "southwest", WSW: "west southwest", W: "west", WNW: "west northwest", NW: "northwest", NNW: "north northwest" }[comp];
    const windy = hi >= 25 ? "Windy" : hi >= 18 ? "Breezy" : "";
    const sc = x => x[0] + x.slice(1).toLowerCase();
    const det = [cov ? `${sc(cov.replace(" Rain", "").replace("Numerous Showers", "Showers"))}${early ? (day ? ", mainly before noon" : ", mainly before midnight") : (day ? ", mainly after noon" : "")}.` : "",
      `${sc(skyW)}, with a ${day ? "high" : "low"} ${T >= 70 && day ? "near" : "around"} ${T}.`,
      windy ? `${windy}, with a ${wdTxt} wind ${lo === hi ? hi : lo + " to " + hi} mph, with gusts as high as ${hi + 8} mph.` : `${wdTxt[0].toUpperCase() + wdTxt.slice(1)} wind ${lo === hi ? "around " + hi : lo + " to " + hi} mph.`,
      cov ? `Chance of precipitation is ${pop}%.` : ""].filter(Boolean).join(" ");
    const wdN = WORDS[ld.getUTCDay()];
    periods.push({ number: n, name: n === 1 ? "Today" : n === 2 ? "Tonight" : day ? wdN : wdN + " Night", startTime: off(s), endTime: off(e), isDaytime: day,
      temperature: T, temperatureUnit: "F", temperatureTrend: "", probabilityOfPrecipitation: { unitCode: "wmoUnit:percent", value: pop >= 20 ? pop : null },
      windSpeed: lo === hi ? `${hi} mph` : `${lo} to ${hi} mph`, windDirection: comp,
      icon: `https://api.weather.gov/icons/land/${day ? "day" : "night"}/${cov ? `rain_showers,${pop}` : skyAvg < 25 ? (day ? "skc" : "skc") : skyAvg < 50 ? "few" : skyAvg < 70 ? "sct" : "bkn"}?size=medium`,
      shortForecast: short, detailedForecast: det });
    s = e; n++; day = !day;
  }
  const fc = { "@context": point["@context"], type: "Feature", geometry: poly,
    properties: { units: "us", forecastGenerator: "BaselineForecastGenerator", generatedAt: iso(GEN), updateTime: iso(ISSUE),
      validTimes: `${iso(G0)}/P7DT13H`, elevation: { unitCode: "wmoUnit:m", value: elev }, periods } };
  fs.writeFileSync(path.join(OUT, `nws-points-${id}.json`), JSON.stringify(point, null, 1));
  fs.writeFileSync(path.join(OUT, `nws-grid-${id}.json`), JSON.stringify(grid));
  fs.writeFileSync(path.join(OUT, `nws-forecast-${id}.json`), JSON.stringify(fc, null, 1));
}
console.log("wrote", Object.keys(H.AREAS).length * 3, "NWS fixtures");
