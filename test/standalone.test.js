/* Tests for the standalone app (index.html). node test/standalone.test.js
   Boots index.html's own script in node with a small fake page, a fake localStorage, a virtual clock and a stubbed fetch
   (the phone sources come from src/fixtures; data/notes.json and api.github.com are scripted per test), then checks:
   boot with and without saved docs, Refresh without and with a GitHub key (old refresh-* releases and tags removed, one
   release created, notes.json polled until newer notes come, notes merged, polling stops), GitHub errors in plain words,
   and that the key never shows in the page or the console and goes nowhere but api.github.com; and the Home for drive
   times control (no home → Keaʻau town, Use my location, Remove, refused or missing location, never showing where). */
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), FX = path.join(ROOT, "src", "fixtures"), fx = n => fs.readFileSync(path.join(FX, n), "utf8");
const HTML = fs.readFileSync(process.env.HTML || path.join(ROOT, "index.html"), "utf8");
const PD_SRC = fs.readFileSync(path.join(ROOT, "src", "phone-data.js"), "utf8");
const KEY = "github_pat_TESTKEY0123456789abcdefABCDEF_xyz";
const T0 = Date.parse("2026-12-14T09:00:00-10:00");

let pass = 0, failN = 0;
const ok = (c, msg) => { if (c) pass++; else { failN++; realLog("FAIL", msg); } };
const sec = s => realLog("--", s);
const realLog = console.log.bind(console);

/* ---------- console capture (the key must never be printed) ---------- */
const CONSOLE = [];
for (const k of ["log", "warn", "error", "info", "debug"]) { const f = console[k].bind(console); console[k] = (...a) => { CONSOLE.push(a.map(String).join(" ")); if (process.env.VERBOSE) f(...a); }; }

/* ---------- virtual clock and timers ---------- */
const RD = Date;
let NOW = T0, TQ = [], TID = 0;
global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
global.setTimeout = (f, ms) => { const id = ++TID; TQ.push({ id, at: NOW + Math.max(0, +ms || 0), f }); return id; };
global.clearTimeout = id => { TQ = TQ.filter(t => t.id !== id); };
global.setInterval = () => 0; global.clearInterval = () => 0;
global.requestAnimationFrame = () => 0;
const flush = async () => { for (let i = 0; i < 60; i++) await new Promise(r => setImmediate(r)); };
/* Move the clock forward, running every timer that comes due on the way (and letting promises settle after each). */
async function advance(ms) {
  const end = NOW + ms;
  await flush();
  for (;;) {
    TQ.sort((a, b) => a.at - b.at || a.id - b.id);
    const t = TQ[0];
    if (!t || t.at > end) break;
    TQ.shift(); NOW = Math.max(NOW, t.at); try { t.f(); } catch (e) { realLog("timer threw", e.message); }
    await flush();
  }
  NOW = end; await flush();
}

/* ---------- fetch stub ---------- */
const PTS = {}, GRIDXY = {};
let PD; // HoloData, for AREAS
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
  if (/air-quality-api\.open-meteo\.com\/v1\/air-quality\?latitude=19\.705[,\d.-]*&longitude=-155\.08[,\d.-]*&current=/.test(url)) return "openmeteo-air.json";
  return null;
}
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body), text: async () => body });
/* NET: { phone: "ok"|"down", notes: object|null (null → 404), gh: (method, url, init) → {status, body} | "down" } */
let NET, CALLS;
global.fetch = async (url, init) => {
  url = String(url); init = init || {};
  CALLS.push({ url, init: { method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body, cache: init.cache } });
  if (url === "./data/notes.json") {
    if (NET.phone === "down") throw new TypeError("Failed to fetch");
    return NET.notes ? resp(200, JSON.stringify(NET.notes)) : resp(404, "Not Found");
  }
  if (url.startsWith("https://api.github.com/")) {
    const r = NET.gh ? NET.gh(init.method || "GET", url, init) : "down";
    if (r === "down") throw new TypeError("Failed to fetch");
    return resp(r.status, r.body == null ? "" : typeof r.body === "string" ? r.body : JSON.stringify(r.body));
  }
  if (NET.phone === "down") throw new TypeError("Failed to fetch");
  const f = route(url);
  return f ? resp(200, fx(f)) : resp(404, '{"status":404}');
};

/* ---------- fake page ---------- */
let els, store, R;
const TERMLOG = [];
function mkEl(id) {
  const e = { id, innerHTML: "", textContent: "", value: "", hidden: false, disabled: false, className: "", _L: {}, attrs: {}, dataset: {},
    style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(t, f) { (this._L[t] = this._L[t] || []).push(f); }, setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
    scrollIntoView() {}, focus() {}, contains: () => false, querySelectorAll: () => [], querySelector: () => null,
    closest(sel) { return /button/.test(sel) && /^(rbtn|ryes|rno|ghsave|ghdel|homeuse|homedel)$/.test(this.id) ? this : null; },
    getBoundingClientRect: () => ({ width: 360, height: 200, top: 0, bottom: 0, left: 0 }),
    parentElement: { getBoundingClientRect: () => ({ width: 360, height: 200 }), classList: { toggle() {} }, dataset: {} } };
  if (id === "term") { let h = ""; Object.defineProperty(e, "innerHTML", { get: () => h, set: v => { h = String(v); if (h) TERMLOG.push(txt(h)); } }); }
  return e;
}
function boot(opts = {}) {
  els = {}; store = { ...(opts.store || {}) }; TQ = [];
  global.__eager = true; global.window = global; global.scrollTo = () => 0; global.matchMedia = () => ({ matches: false }); global.innerWidth = 360; global.innerHeight = 740;
  global.document = { getElementById: id => els[id] || (els[id] = mkEl(id)), querySelectorAll: () => [], querySelector: () => null, addEventListener() {},
    createTreeWalker() { return { nextNode: () => false }; }, body: { dataset: {}, classList: { add() {}, remove() {}, toggle() {} } },
    documentElement: { classList: { toggle() {}, add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } } };
  global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  delete global.HoloData;
  if (!opts.noLib) { (0, eval)(PD_SRC); PD = global.HoloData; }
  const js = [...HTML.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n")
    .replace(/\}\s*$/, ";global.__r={get C(){return C},F:x=>eval(x)};}");
  eval(js);
  R = global.__r;
}
if (!PD) { (0, eval)(PD_SRC); PD = global.HoloData; }
for (const id in PD.AREAS) { const p = JSON.parse(fx(`nws-points-${id}.json`)).properties; PTS[`${PD.AREAS[id].lat},${PD.AREAS[id].lon}`] = id; GRIDXY[`${p.gridX},${p.gridY}`] = id; }

const txt = s => String(s).replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
const msg = () => els.rmsg ? String(els.rmsg.textContent) : "";
const term = () => TERMLOG.length ? TERMLOG[TERMLOG.length - 1] : ""; // the last thing the terminal printed (it hides itself a few seconds later)
const pageText = () => Object.values(els).map(e => `${e.innerHTML || ""} ${e.textContent || ""}`).join("\n");
function click(id) {
  const b = document.getElementById(id), row = /^gh/.test(id) ? "ghbox" : /^home/.test(id) ? "homebox" : "rrow";
  for (const f of (els[row]._L.click || [])) f({ target: b, preventDefault() {}, stopPropagation() {} });
}
/* A scripted navigator.geolocation: answer(ok, err) gets each request's callbacks; null means no geolocation at all. */
let GEO_N = 0;
function geo(answer) {
  GEO_N = 0;
  const nav = answer === null ? {} : { geolocation: { getCurrentPosition(ok, err) { GEO_N++; setTimeout(() => answer(ok, err), 300); } } };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true, writable: true });
}
const ghCalls = () => CALLS.filter(c => c.url.startsWith("https://api.github.com/"));
const phoneCalls = () => CALLS.filter(c => /api\.weather\.gov|tidesandcurrents|usgs|open-meteo/.test(c.url));

const NOTES_OLD = { asOf: "2026-12-13T16:00:00-10:00", days: [], status: { kehena: { level: "closed", note: "Old note.", checked: "2026-12-13" } }, gaps: ["Old notes gap."] };
const NOTES_NEW = {
  asOf: "2026-12-14T11:01:00-10:00", days: [],
  status: { kehena: { level: "closed", note: "Closed for a test.", checked: "2026-12-14", src: "a test" } },
  water: { open: [], checked: "Mon Dec 14, 8:50 AM", src: "https://eha-cloud.doh.hawaii.gov/cwb/#!/landing" },
  volcano: { level: "WATCH", code: "ORANGE", asOf: "USGS update Mon Dec 14, 8:10 AM HST", text: "Test narrative.", fountaining: false },
  rivers: [{ id: "wailuku", name: "Wailuku River at Piʻihonua", cfs: 400, ft: 5.2, pct: 250, below: 12.8, at: "Mon Dec 14, 8:30 AM" }],
  gaps: ["New notes gap."]
};
/* A scripted GitHub: releases list, deletes, create, and notes.json answers in turn. */
function github(o = {}) {
  const G = { releases: o.releases || [], notesSeq: (o.notesSeq || []).slice(), created: null, deletes: [], contentsGets: 0 };
  G.fn = (method, url, init) => {
    const p = url.replace("https://api.github.com", "");
    if (o.down) return "down";
    if (o.status && o.status[method + " " + p.split("?")[0].replace(/\/\d+$/, "/:id").replace(/tags\/.+$/, "tags/:tag")]) return { status: o.status[method + " " + p.split("?")[0].replace(/\/\d+$/, "/:id").replace(/tags\/.+$/, "tags/:tag")] };
    if (method === "GET" && p === "/repos/lewisdiwinslio/holoholo/releases?per_page=100") return { status: 200, body: G.releases };
    let m;
    if (method === "DELETE" && (m = /^\/repos\/lewisdiwinslio\/holoholo\/releases\/(\d+)$/.exec(p))) { G.deletes.push("release " + m[1]); return G.releases.some(r => String(r.id) === m[1] && !r.gone) ? { status: 204 } : { status: 404, body: { message: "Not Found" } }; }
    if (method === "DELETE" && (m = /^\/repos\/lewisdiwinslio\/holoholo\/git\/refs\/tags\/(.+)$/.exec(p))) { G.deletes.push("tag " + decodeURIComponent(m[1])); return G.releases.some(r => r.tag_name === decodeURIComponent(m[1]) && !r.noTag) ? { status: 204 } : { status: 422, body: { message: "Reference does not exist" } }; }
    if (method === "POST" && p === "/repos/lewisdiwinslio/holoholo/releases") { G.created = JSON.parse(init.body); return { status: 201, body: { id: 99, tag_name: G.created.tag_name } }; }
    if (method === "GET" && p === "/repos/lewisdiwinslio/holoholo/contents/data/notes.json") {
      G.contentsGets++; const n = G.notesSeq.length > 1 ? G.notesSeq.shift() : G.notesSeq[0];
      if (n === "down") return "down";
      if (typeof n === "number") return { status: n, body: { message: "x" } };
      return n ? { status: 200, body: JSON.stringify(n) } : { status: 404, body: { message: "Not Found" } };
    }
    return { status: 404, body: { message: "Not Found" } };
  };
  return G;
}
const hstStamp = ms => new RD(ms - 36e6).toISOString().replace(/\D/g, "").slice(0, 14);

async function main() {
  /* 1. Boot with nothing saved: the built-in copy first, then the phone's own read. */
  sec("boot, nothing saved");
  NOW = T0; CALLS = []; NET = { phone: "ok", notes: null, gh: null };
  boot();
  ok(R.C.asOf === "2026-12-11T18:05:00-10:00", "first draw is the built-in Dec 11 copy");
  ok(/Reading the latest forecasts/.test(msg()), "says it is reading the forecasts: " + msg());
  await advance(1000);
  ok(R.C.asOf === "2026-12-14T09:00:00-10:00", "phone doc replaces it (asOf " + R.C.asOf + ")");
  ok(CALLS.some(c => c.url === "./data/notes.json" && c.init.cache === "no-store"), "data/notes.json read with cache: no-store");
  ok(/Forecasts read at 9:00 AM from NWS, NOAA, USGS and Open-Meteo\./.test(msg()), "line under Refresh: " + msg());
  ok(!ghCalls().length, "no GitHub calls without a key");
  ok(store["hh-doc-latest"] && store["hh-doc-h1"] && store["hh-doc-h2"] && store["hh-doc-merged"], "phone docs saved");
  ok(!("hh-notes" in store), "no notes saved when notes.json is missing (404)");
  ok(Object.keys((R.C.hourly || {}).areas || {}).length === 17, "hourly rows for 17 areas");
  const cld = R.F('(()=>{const d0=day;day=0;CLD_K="";const n=(mapCloud().match(/url\\(#cld/g)||[]).length;day=d0;CLD_K="";return n})()');
  ok(cld > 0, "map's daytime cloud haze drawn from the phone's hourly rows (" + cld + " runs)");
  ok(/Updated just now · Mon, Dec 14, 9:00 AM HST/.test(els.age.textContent), "age line: " + els.age.textContent);
  const rv = (R.C.rivers || [])[0];
  ok(rv && rv.cfs === 482 && rv.pct === null, "river reading kept, its 75 cfs estimate of normal dropped (pct " + (rv && rv.pct) + ")");
  R.F("render()"); R.F('setView("cond")'); R.F("render()");
  const tiles = txt(els.tiles.innerHTML);
  ok(/Wailuku River 482 cfs 5\.41 ft on the gauge, 12\.6 ft below flood stage/.test(tiles), "river tile without times normal");
  ok(!/× normal|times normal/.test(tiles + txt(els.talerts.innerHTML)), "no made-up 'times normal' or river alert");
  ok(/Air · vog AQI 19 Good in Hilo \(model estimate\), Mon Dec 14, 9 AM\./.test(tiles), "air tile with its own time");
  const bul = txt(R.F("bulletinsHtml()"));
  ok(/Main pollutant: PM2\.5\. Sulfur dioxide: 2\.3/.test(bul) && /not a monitor reading/.test(bul), "air bulletin: pollutant, SO2 and the model note");
  ok(/USGS's typical flow for the date wasn't read/.test(bul), "river bulletin says the typical flow wasn't read");
  ok(!/undefined|NaN/.test(bul + tiles), "no undefined/NaN in bulletins and tiles");
  sec("tide chart now line and NWS swell outlook");
  ok(R.F('(()=>{const t=todayIdx();return t>=0&&isTodayDay(sideDay(C.days[t],"w"))})()'), "a West-side copy of today still counts as today");
  ok(R.F('["e","w","n","s"].every(sd=>/ff55ff/.test(tideChart(todayIdx(),sd)))'), "tide chart has the now line on every side");
  const SW = 'An extra-large northwest swell arrives Tuesday night and peaks Wednesday, with warning-level surf expected on exposed north and west shores; another large one arrives Thursday night and peaks Friday, possibly warning level again. Small east swell below advisory level Thursday.';
  const sw = (d, side, note) => R.F(`(()=>{const a=C.surfIssued,b=C.asOf;C.surfIssued="NWS surf forecast, issued 8:53 AM HST Mon Dec 14, 2026";C.asOf="2026-12-14T09:00:00-10:00";const r=swellOn(${JSON.stringify(note || SW)},"${d}","${side}");C.surfIssued=a;C.asOf=b;return r})()`);
  ok(sw("Wed Dec 16", "west") === "NWS expects warning-level surf on west-facing shores Wednesday", "Wednesday peak named: " + sw("Wed Dec 16", "west"));
  ok(sw("Fri Dec 18", "north") === "NWS says surf on north-facing shores may reach warning level Friday", "possible warning said as possible");
  ok(sw("Thu Dec 17", "west") === "" && sw("Tue Dec 15", "west") === "", "the arrival night and other days are not flagged");
  ok(sw("Wed Dec 16", "east") === "", "a shore the sentence doesn't name is not flagged");
  ok(sw("Thu Dec 17", "west", "Moderate surf below advisory level Thursday.") === "", "below advisory level is not flagged");
  ok(sw("Wed Dec 23", "west") === "", "a Wednesday a week later is not flagged");
  const SAVED = { ...store };

  /* 2. Boot with saved docs while offline: the saved conditions with their real time. */
  sec("boot from saved docs, offline");
  NOW = T0 + 3 * 36e5; CALLS = []; NET = { phone: "down", notes: null, gh: null };
  boot({ store: SAVED });
  ok(R.C.asOf === "2026-12-14T09:00:00-10:00", "saved phone doc shown at once");
  await advance(1000);
  ok(R.C.asOf === "2026-12-14T09:00:00-10:00", "still the saved doc after the failed read");
  ok(/Couldn't reach the forecast services/.test(msg()) && /Mon, Dec 14, 9:00 AM HST/.test(msg()), "says it couldn't read and names the saved time: " + msg());
  ok(/Updated 3 hr ago/.test(els.age.textContent), "age line shows the saved doc's real age: " + els.age.textContent);
  ok(/Air quality \(3 hours old\)/.test(msg()), "old readings named by their own time: " + msg());

  sec("boot from saved docs, offline, reader script missing");
  CALLS = [];
  boot({ store: { ...SAVED, "hh-notes": JSON.stringify(NOTES_NEW), "hh-doc-merged": JSON.stringify({ ...JSON.parse(SAVED["hh-doc-merged"]), status: NOTES_NEW.status, notesAsOf: NOTES_NEW.asOf }) }, noLib: true });
  await advance(1000);
  ok(R.C.asOf === "2026-12-14T09:00:00-10:00", "saved merged doc shown without the reader");
  ok(R.C.status && R.C.status.kehena && R.C.status.kehena.note === "Closed for a test.", "its notes (closures) shown too");
  ok(/didn't load/.test(msg()), "says the reader didn't load: " + msg());

  /* 3. Refresh without a key: the phone read only, and a line about the key. */
  sec("Refresh without a key");
  NOW = T0 + 36e5; CALLS = []; NET = { phone: "ok", notes: null, gh: null };
  boot({ store: SAVED }); await advance(1000);
  const n0 = phoneCalls().length; CALLS = [];
  click("rbtn"); await advance(1000);
  ok(phoneCalls().length > 20 && n0 > 20, `phone sources read again (${phoneCalls().length} calls)`);
  ok(/^2026-12-14T10:00:0\d-10:00$/.test(R.C.asOf), "new phone doc shown (" + R.C.asOf + ")");
  ok(!ghCalls().length, "no GitHub calls");
  ok(/need the GitHub key\. You can add it in Settings and keys, at the bottom of this page/.test(msg()), "key-needed line: " + msg());
  ok(/9600 BPS/.test(term()) && /DOWNLOAD COMPLETE/.test(term()), "terminal: " + term());
  ok(els.rbtn.textContent === "Refresh conditions" && els.rbtn.attrs["aria-disabled"] === "false", "button back to Refresh conditions");

  /* 4. Refresh with a key: tidy old releases, one new release, poll, merge, stop. */
  sec("Refresh with a key");
  NOW = T0 + 2 * 36e5; CALLS = [];
  const G = github({ releases: [{ id: 11, tag_name: "refresh-20261213153000" }, { id: 12, tag_name: "v1.0" }, { id: 13, tag_name: "refresh-x", gone: true, noTag: true }],
    notesSeq: [...Array(9).fill(NOTES_OLD), NOTES_NEW] });
  NET = { phone: "ok", notes: NOTES_OLD, gh: G.fn };
  boot({ store: { ...SAVED, "hh-gh-key": KEY } }); await advance(1000);
  ok(R.C.notesAsOf === NOTES_OLD.asOf, "notes.json from Pages merged on open (" + R.C.notesAsOf + ")");
  ok(R.C.status.kehena.note === "Old note.", "closure from those notes");
  CALLS = []; const clickAt = NOW;
  click("rbtn"); await advance(500);
  const gc = ghCalls();
  ok(gc[0] && gc[0].init.method === "GET" && /\/releases\?per_page=100$/.test(gc[0].url), "lists releases first");
  ok(JSON.stringify(G.deletes) === JSON.stringify(["release 11", "tag refresh-20261213153000", "release 13", "tag refresh-x"]), "deletes refresh-* releases and tags only, 404/422 ignored: " + JSON.stringify(G.deletes));
  ok(G.created && G.created.tag_name === "refresh-" + hstStamp(clickAt), "tag is refresh-<YYYYMMDDHHmmss HST>: " + (G.created && G.created.tag_name));
  ok(G.created && /^refresh-2026121411000\d$/.test(G.created.tag_name), "tag in HST (11 AM): " + (G.created && G.created.tag_name));
  ok(G.created && G.created.target_commitish === "main" && G.created.name === "Refresh" && G.created.body === "Started from the Holoholo app" && G.created.draft === false && G.created.prerelease === false, "release body: " + JSON.stringify(G.created));
  ok(gc.every(c => c.init.headers.Authorization === "Bearer " + KEY && c.init.headers["X-GitHub-Api-Version"] === "2022-11-28"), "every GitHub call carries the key and API version");
  ok(gc.filter(c => !/contents/.test(c.url)).every(c => c.init.headers.Accept === "application/vnd.github+json"), "Accept: application/vnd.github+json");
  ok(store["hh-gh-wait"] && JSON.parse(store["hh-gh-wait"]).before === Date.parse(NOTES_OLD.asOf), "wait saved with the notes time it started from");
  ok(/Claude is checking closures and volcano notes \(started just now\)/.test(msg()), "waiting line: " + msg());
  ok(/WAITING FOR CARRIER/.test(term()) && /REQUEST SENT/.test(term()), "terminal waits: " + term());
  ok(els.rbtn.textContent === "Refreshing…" && els.rbtn.attrs["aria-disabled"] === "true", "button shows Refreshing… and is off");
  await advance(20e3);
  const p1 = ghCalls().filter(c => /contents\/data\/notes\.json$/.test(c.url));
  ok(p1.length === 1 && p1[0].init.headers.Accept === "application/vnd.github.raw+json" && p1[0].init.cache === "no-store", "polls notes.json raw, no-store, after 20 s");
  ok(R.C.notesAsOf === NOTES_OLD.asOf, "same notes: nothing changes");
  await advance(100e3);
  ok(/started 2 min ago/.test(msg()), "elapsed minutes shown: " + msg());

  sec("reopen while waiting");
  const MID = { ...store };
  boot({ store: MID }); await advance(1000);
  ok(/Claude is checking/.test(msg()) && els.rbtn.textContent === "Refreshing…", "wait resumes on reopen: " + msg());
  const before = G.contentsGets;
  await advance(25e3);
  ok(G.contentsGets > before, "polling resumed");
  await advance(60e3);
  ok(R.C.notesAsOf === NOTES_NEW.asOf, "newer notes merged (" + R.C.notesAsOf + ")");
  ok(R.C.status.kehena.note === "Closed for a test.", "closure from the new notes");
  ok(R.C.volcano.text === "Test narrative." && R.C.volcano.level === "WATCH", "volcano narrative from notes, level from the phone");
  ok(R.C.asOf.startsWith("2026-12-14T"), "phone forecasts kept");
  ok(!("hh-gh-wait" in store), "wait cleared");
  ok(JSON.parse(store["hh-notes"]).asOf === NOTES_NEW.asOf, "new notes saved");
  ok(/Claude's notes came in at 11:01 AM/.test(msg()), "end line: " + msg());
  ok(/DOWNLOAD COMPLETE/.test(term()), "terminal: " + term());
  ok(/Claude's notes Mon, Dec 14, 11:01 AM HST/.test(els.srct.textContent), "source line names the notes time: " + els.srct.textContent);
  const rv2 = R.C.rivers[0];
  ok(rv2.pct === Math.round(rv2.cfs * 250 / 400) && rv2.pctFrom === "notes", "river percent from the notes' USGS median (" + rv2.pct + "%)");
  const g2 = G.contentsGets; await advance(5 * 6e4);
  ok(G.contentsGets === g2, "polling stopped");
  R.F('setView("cond")'); R.F("render()");
  ok(/Wailuku River at Piʻihonua running high, about 3× normal/.test(txt(els.talerts.innerHTML)), "river alert from a real median: " + txt(els.talerts.innerHTML));

  sec("notes under an hour old: ask first");
  CALLS = []; const G2 = github({ notesSeq: [NOTES_NEW] }); NET.gh = G2.fn; NET.notes = NOTES_NEW;
  click("rbtn"); await advance(1000);
  ok(/Claude's notes were updated/.test(msg()) && /Refresh anyway/.test(els.rrow.innerHTML), "asks before a new Claude run: " + msg());
  ok(!ghCalls().length && phoneCalls().length > 20, "forecasts read, no GitHub call yet");
  click("ryes"); await advance(500);
  ok(G2.created && /^refresh-\d{14}$/.test(G2.created.tag_name), "Refresh anyway starts the run");
  await advance(WAIT(15));
  ok(!("hh-gh-wait" in store) && /didn't come back within 15 minutes/.test(msg()), "gives up after 15 minutes: " + msg());
  ok(/NO CARRIER/.test(term()), "terminal: " + term());
  const g3 = G2.contentsGets; ok(g3 >= 40 && g3 <= 47, `about one look every 20 s (${g3})`);
  await advance(5 * 6e4); ok(G2.contentsGets === g3, "no more looks after giving up");

  /* 5. GitHub errors in plain words, no tight retry loops. */
  for (const [name, gopt, re] of [
    ["401", { status: { "GET /repos/lewisdiwinslio/holoholo/releases": 401 } }, /GitHub didn't accept the key/],
    ["403 on create", { status: { "POST /repos/lewisdiwinslio/holoholo/releases": 403 } }, /the key can't make releases on holoholo/],
    ["404 on create", { status: { "POST /repos/lewisdiwinslio/holoholo/releases": 404 } }, /the key can't make releases on holoholo/],
    ["403 on delete", { releases: [{ id: 5, tag_name: "refresh-1" }], status: { "DELETE /repos/lewisdiwinslio/holoholo/releases/:id": 403 } }, /the key can't make releases on holoholo/],
    ["network", { down: true }, /Couldn't reach GitHub/]]) {
    sec("GitHub error: " + name);
    NOW = T0 + 5 * 36e5; CALLS = []; const Ge = github(gopt);
    NET = { phone: "ok", notes: null, gh: Ge.fn };
    boot({ store: { ...SAVED, "hh-gh-key": KEY } }); await advance(1000);
    click("rbtn"); await advance(1000);
    ok(re.test(msg()), `${name}: ${msg()}`);
    ok(!Ge.created || name === "403 on create" || name === "404 on create", `${name}: no release made`);
    ok(!("hh-gh-wait" in store), `${name}: no wait saved`);
    ok(/NO CARRIER/.test(term()) && els.rbtn.textContent === "Refresh conditions", `${name}: terminal and button reset`);
    const n = ghCalls().length; await advance(10 * 6e4);
    ok(ghCalls().length === n, `${name}: no retries (${n} calls)`);
  }

  sec("401 while polling stops the wait");
  CALLS = []; const G4 = github({ notesSeq: [401] }); NET = { phone: "ok", notes: null, gh: G4.fn };
  boot({ store: { ...SAVED, "hh-gh-key": KEY } }); await advance(1000); click("rbtn"); await advance(21e3);
  ok(/GitHub didn't accept the key/.test(msg()) && !("hh-gh-wait" in store), "stops on 401: " + msg());

  /* 6. The key box: save, show only whether a key is saved, remove. */
  sec("GitHub key box");
  boot({ store: { ...SAVED } }); await advance(1000);
  R.F("render()");
  ok(els.ghbox.hidden === false, "key box shows under Refresh");
  ok(els.ghstate.textContent === "No key saved", "no key saved");
  els.ghkey.value = "not a key"; click("ghsave");
  ok(!("hh-gh-key" in store) && /doesn't look like a GitHub key/.test(els.ghnote.textContent), "junk refused");
  els.ghkey.value = "  " + KEY + " "; click("ghsave");
  ok(store["hh-gh-key"] === KEY && els.ghkey.value === "" && els.ghstate.textContent === "Key saved on this phone", "key saved, box emptied");
  R.F("FOPEN=false;render()"); ok(els.ghbox.hidden === false, "still shown with Filters closed: it lives under Refresh now");
  click("ghdel"); ok(!("hh-gh-key" in store) && els.ghstate.textContent === "No key saved", "key removed");
  ok(/type="password" id="ghkey"/.test(HTML), "key box is a password input");

  /* 7. Home for drive times: kept only in hh-home, rounded, never shown; without it, Keaʻau town as before. */
  sec("home for drive times");
  {
  ok(!/DNODE\.push\(\[\s*-?\d/.test(HTML) && !/\["home","home",\s*-?\d/.test(HTML), "no home point written into index.html");
  ok(/id="homebox"[^>]*hidden/.test(HTML) && /Home for drive times/.test(HTML), "home box is in the page, hidden until Filters open");
  const spot = id => `SPOTS.find(s=>s.id===${JSON.stringify(id)})`, DRV = id => R.F(`dv(${spot(id)})`);
  const PT = [20.0234, -155.6712], RND = "[20.02,-155.67]"; // a test point in Waimea town, not anyone's home
  const where = () => [String(PT[0]), String(PT[1]), "20.02", "155.67", "20.0234", "155.6712"].filter(x => pageText().includes(x));
  CALLS = []; NET = { phone: "ok", notes: null, gh: null }; geo(null);
  boot({ store: { ...SAVED } }); await advance(1000); R.F("FOPEN=true;render()");
  ok(R.F("HOMEB") === "keaau" && R.F("BASE") === "keaau" && !R.F("BASES.some(b=>b[0]==='home')"), "no home: Keaʻau town is home and base");
  ok(DRV("kehena") === R.F(spot("kehena") + ".drive") && DRV("kahaluu") === R.F(spot("kahaluu") + ".drive"), "no home: each spot keeps its own Keaʻau drive time");
  ok(R.F("DNODE.length") === 26 && R.F("DG.length") === 26 && !("home" in R.F("DROW")), "no home: no home road point");
  ok(els.homebox.hidden === false && els.homestate.textContent === "No home set" && els.homedel.disabled === true, "box shows no home set, Remove off");
  ok(/Keaʻau town/.test(els.homenote.textContent), "note says drive times start from Keaʻau town: " + els.homenote.textContent);
  ok(/Keaʻau \(home\)/.test(els.filt.innerHTML) && !/value="home"/.test(els.filt.innerHTML), "base picker: Keaʻau (home), no empty Home");
  ok(!/undefined|NaN|\[object/.test(txt(els.list.innerHTML + els.filt.innerHTML + els.best.innerHTML)), "no junk text without a home");
  R.F("FOPEN=false;render()"); ok(els.homebox.hidden === true, "hidden with Filters closed"); R.F("FOPEN=true;render()");
  click("homeuse"); ok(/can't share its location/.test(els.homenote.textContent) && !("hh-home" in store), "no geolocation: plain message, nothing saved");
  // a stale saved base of "home" with no home saved falls back to Keaʻau town
  boot({ store: { ...SAVED, "eo-base": '"home"', "eo-trip": '"home"', "hh-home": '"not a point"' } }); await advance(1000);
  ok(R.F("BASE") === "keaau" && R.F("TRIPB") === "" && R.F("HOMEB") === "keaau", "stale home base or bad hh-home: back to Keaʻau town");
  boot({ store: { ...SAVED, "hh-home": "[37.77,-122.42]" } }); await advance(1000);
  ok(R.F("HOMEB") === "keaau" && R.F("DNODE.length") === 26, "a saved home off the island is ignored");
  // Use my location: one request per press, rounded, saved, drive times from home
  boot({ store: { ...SAVED } }); await advance(1000); R.F("FOPEN=true;render()");
  const before = { kehena: DRV("kehena"), kahaluu: DRV("kahaluu"), waipio: DRV("waipio") };
  geo(ok => ok({ coords: { latitude: PT[0], longitude: PT[1], accuracy: 30 } }));
  click("homeuse"); click("homeuse");
  ok(GEO_N === 1 && els.homeuse.disabled === true && /Asking/.test(els.homenote.textContent), "one location request while waiting: " + GEO_N);
  await advance(1000);
  ok(store["hh-home"] === RND, "saved rounded to 2 decimals: " + store["hh-home"]);
  ok(R.F("HOMEB") === "home" && R.F("BASE") === "home" && store["eo-base"] === '"home"', "home is now home and base");
  ok(els.homestate.textContent === "Home set on this phone" && els.homedel.disabled === false && els.homeuse.disabled === false, "box says a home is set");
  ok(/Home saved/.test(els.homenote.textContent), "saved message: " + els.homenote.textContent);
  const after = { kehena: DRV("kehena"), kahaluu: DRV("kahaluu"), waipio: DRV("waipio") };
  ok(after.kehena > before.kehena + 60 && after.kahaluu < before.kahaluu - 30 && after.waipio < before.waipio, "drive times change: " + JSON.stringify({ before, after }));
  ok(R.F("DNODE.length") === 27 && R.F("DG.length") === 27 && R.F("DG.every(r=>r.length===27)") && R.F("DROW.home.length") === 27 && R.F("DROW.hilo.length") === 27, "home is a road point of its own");
  ok(R.F("BASE_RG.home") === "nkohala" && R.F("hrKey()") === "waimea", "home's part of the island and hourly forecast from its nearest town");
  ok(/From Home/.test(els.filt.innerHTML), "base picker shows Home");
  ok(where().length === 0, "home's coordinates are not in the page: " + where());
  ok(!/undefined|NaN|\[object/.test(txt(els.list.innerHTML + els.filt.innerHTML + els.best.innerHTML)), "no junk text with a home");
  { const ph = R.F('(()=>{const m=planMode;planMode="full";const h=planHtml();planMode=m;return h})()') || ""; ok(/Back home/.test(ph) && !/undefined|NaN/.test(txt(ph)), "a day plan ends back home: " + txt(ph).slice(-80)); }
  ok(Number.isFinite(R.F(`legW(${spot("waipio")},${spot("kehena")})`)), "trip legs work with the home road point");
  // home moved: still one home road point
  geo(ok => ok({ coords: { latitude: 19.7241, longitude: -155.0868 } })); click("homeuse"); await advance(1000);
  ok(store["hh-home"] === "[19.72,-155.09]" && R.F("DNODE.length") === 27 && R.F("BASES.filter(b=>b[0]==='home').length") === 1, "home moved, still one home point");
  ok(DRV("kehena") < after.kehena, "drive times follow the moved home");
  geo(ok => ok({ coords: { latitude: PT[0], longitude: PT[1] } })); click("homeuse"); await advance(1000);
  // home set before load: same drive times after a reload
  boot({ store: { ...store } }); await advance(1000); R.F("FOPEN=true;render()");
  ok(R.F("HOMEB") === "home" && R.F("BASE") === "home" && DRV("kehena") === after.kehena && DRV("kahaluu") === after.kahaluu, "reload keeps home and its drive times");
  ok(els.homestate.textContent === "Home set on this phone" && where().length === 0, "after reload: set, and never shown");
  // a trip base is kept when home is removed
  R.F('setBase("kona")'); ok(R.F("TRIPB") === "kona", "trip base picked");
  click("homedel");
  ok(!("hh-home" in store) && R.F("HOMEB") === "keaau" && R.F("BASE") === "kona" && R.F("TRIPB") === "kona", "Remove: home gone, trip base kept");
  ok(R.F("DNODE.length") === 26 && R.F("DG.length") === 26 && R.F("DG.every(r=>r.length===26)") && !("home" in R.F("DROW")) && !R.F("Object.values(DATT).some(a=>a.some(([n])=>n>=26))"), "Remove: home road point gone");
  R.F('setBase("home")'); ok(R.F("BASE") === "kona", "home can't be picked once removed");
  // remove while home is the base: back to Keaʻau town
  geo(ok => ok({ coords: { latitude: PT[0], longitude: PT[1] } })); click("homeuse"); await advance(1000);
  ok(R.F("BASE") === "home", "home set again");
  click("homedel");
  ok(R.F("BASE") === "keaau" && R.F("HOMEB") === "keaau" && DRV("kehena") === before.kehena && els.homestate.textContent === "No home set" && els.homedel.disabled === true, "Remove: back to Keaʻau town drive times");
  ok(/Removed/.test(els.homenote.textContent) && !/value="home"/.test(els.filt.innerHTML), "removed message, no Home left in the picker");
  // refused, timed out, off the island
  geo((ok, err) => err({ code: 1, message: "User denied Geolocation" })); click("homeuse"); await advance(1000);
  ok(GEO_N === 1 && /turned off/.test(els.homenote.textContent) && !("hh-home" in store) && R.F("BASE") === "keaau", "denied: plain message, nothing saved: " + els.homenote.textContent);
  ok(!/User denied/.test(pageText()), "browser's own error text not shown");
  geo((ok, err) => err({ code: 3 })); click("homeuse"); await advance(1000);
  ok(/took too long/.test(els.homenote.textContent) && !("hh-home" in store) && els.homeuse.disabled === false, "timeout: plain message, can try again");
  geo((ok, err) => err({ code: 2 })); click("homeuse"); await advance(1000);
  ok(/couldn't find its location/.test(els.homenote.textContent) && !("hh-home" in store), "unavailable: plain message");
  geo(ok => ok({ coords: { latitude: 37.7749, longitude: -122.4194 } })); click("homeuse"); await advance(1000);
  ok(/isn't on Hawaiʻi Island/.test(els.homenote.textContent) && !("hh-home" in store) && R.F("HOMEB") === "keaau", "off the island: not saved");
  ok(!pageText().includes("37.77") && !pageText().includes("122.4"), "refused point not shown either");
  ok(!/hh-home/.test(pageText()), "storage key name not shown");
  }

  /* 8. The key goes nowhere but api.github.com and never shows. */
  sec("key safety");
  const ALL = [];
  { // one more full run with a key to collect every call
    CALLS = []; const G5 = github({ notesSeq: [NOTES_NEW] }); NET = { phone: "ok", notes: null, gh: G5.fn };
    boot({ store: { ...SAVED, "hh-gh-key": KEY } }); await advance(1000); click("rbtn"); await advance(25e3); ALL.push(...CALLS);
  }
  const leak = ALL.filter(c => !c.url.startsWith("https://api.github.com/") && JSON.stringify(c).includes(KEY.slice(11, 30)));
  ok(ALL.some(c => c.url.startsWith("https://api.github.com/")) && leak.length === 0, `key sent only to api.github.com (${leak.map(c => c.url).join(", ")})`);
  ok(ALL.every(c => !c.url.includes(KEY.slice(11, 30)) && !String(c.init.body || "").includes(KEY.slice(11, 30))), "key never in a URL or body");
  ok(!pageText().includes(KEY.slice(11, 30)), "key not in the page text");
  ok(!CONSOLE.some(l => l.includes(KEY.slice(11, 30))), `key not in console output (${CONSOLE.length} lines)`);
  ok(!/"hh-gh-key"|hh-gh-key/.test(pageText()), "storage key name not shown either");

  realLog(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
}
const WAIT = m => m * 6e4 + 30e3;
main().catch(e => { realLog("FAIL test crashed:", e.stack); process.exit(1); });
