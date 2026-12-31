import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const OUT = "inutero-data.json";
const BASE = "data/baseline-heat.json";
const UA = { "User-Agent": "inutero-data/1.0 (non-commercial artwork; github.com/AlteredData-netizen/inutero-data)" };

// --- tempo della gestazione: giorno 0 = 26 dic 2026, termine al giorno 280 ---
const DAY0 = Date.UTC(2026, 11, 26);
const LEN = 281;
const now = new Date();
const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
const diff = Math.floor((today - DAY0) / 86400000);
const gestation = diff < 0
  ? { day0: "2026-12-26", day: null, cycle: 0, daysToStart: -diff }
  : { day0: "2026-12-26", day: diff % LEN, cycle: Math.floor(diff / LEN) + 1, daysToStart: 0 };

const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};
const prevSources = (prev.sources && !Array.isArray(prev.sources)) ? prev.sources : {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJSON(url, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { last = e; if (i < tries) await sleep(String(e.message).includes("429") ? 65000 : 5000 * i); }
  }
  throw last;
}
async function getText(url, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(90000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.text();
    } catch (e) { last = e; if (i < tries) await sleep(String(e.message).includes("429") ? 65000 : 5000 * i); }
  }
  throw last;
}
const doy = (s) => { const [y, m, d] = s.split("-").map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000); };
const r1 = (x) => Math.round(x * 10) / 10;

// --- FONTE: calore (Open-Meteo, CC BY 4.0) ---
const POINTS = [
  ["Delhi", 28.61, 77.21], ["Karachi", 24.86, 67.01], ["Dhaka", 23.81, 90.41], ["Riyadh", 24.71, 46.68],
  ["Tehran", 35.69, 51.39], ["Cairo", 30.04, 31.24], ["Lagos", 6.52, 3.38], ["Kinshasa", -4.32, 15.31],
  ["Johannesburg", -26.2, 28.05], ["Madrid", 40.42, -3.70], ["Rome", 41.90, 12.50], ["Moscow", 55.76, 37.62],
  ["Beijing", 39.90, 116.40], ["Tokyo", 35.68, 139.69], ["Manila", 14.60, 120.98], ["Jakarta", -6.21, 106.85],
  ["Sydney", -33.87, 151.21], ["Phoenix", 33.45, -112.07], ["New York", 40.71, -74.01], ["Mexico City", 19.43, -99.13],
  ["Lima", -12.05, -77.04], ["Sao Paulo", -23.55, -46.63]
];

async function buildBaseline() {
  const points = {};
  for (const [name, lat, lon] of POINTS) {
    const j = await getJSON(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=1991-01-01&end_date=2020-12-31&daily=temperature_2m_max&timezone=auto`);
    const sum = new Array(366).fill(0), cnt = new Array(366).fill(0);
    j.daily.time.forEach((t, i) => { const v = j.daily.temperature_2m_max[i]; if (v != null) { const k = doy(t); sum[k] += v; cnt[k]++; } });
    const mean = [];
    for (let d = 0; d < 366; d++) {
      let s = 0, c = 0;
      for (let k = -7; k <= 7; k++) { const q = (d + k + 366) % 366; s += sum[q]; c += cnt[q]; }
      mean.push(c ? r1(s / c) : null);
    }
    points[name] = mean;
    console.log("baseline: " + name);
    await sleep(12000);
  }
  return { period: "1991-2020", window: "+-7 days", source: "Open-Meteo Historical Weather API (ERA5)", points };
}

async function heat() {
  let base;
  if (existsSync(BASE)) base = JSON.parse(readFileSync(BASE, "utf8"));
  else { base = await buildBaseline(); mkdirSync("data", { recursive: true }); writeFileSync(BASE, JSON.stringify(base) + "\n"); }
  const lats = POINTS.map((p) => p[1]).join(","), lons = POINTS.map((p) => p[2]).join(",");
  const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&daily=temperature_2m_max&past_days=1&forecast_days=1&timezone=auto`);
  const arr = Array.isArray(j) ? j : [j];
  const points = [];
  arr.forEach((loc, i) => {
    const name = POINTS[i][0];
    const t = loc.daily.time[0], v = loc.daily.temperature_2m_max[0];
    const b = base.points[name] ? base.points[name][doy(t)] : null;
    if (v != null && b != null) points.push({ name, date: t, tmax: r1(v), anomaly: r1(v - b) });
  });
  if (!points.length) throw new Error("nessun punto valido");
  const hot = points.filter((p) => p.anomaly >= 5);
  return {
    metrics: {
      meanAnomaly: r1(points.reduce((a, p) => a + p.anomaly, 0) / points.length),
      hotShare: Math.round((hot.length / points.length) * 100) / 100,
      maxTmax: Math.max(...points.map((p) => p.tmax))
    },
    points,
    events: hot.map((p) => ({ source: "heat", date: p.date, place: p.name, value: p.anomaly, unit: "C above 1991-2020 mean" }))
  };
}

// --- FONTE: CO2 atmosferica, Mauna Loa (NOAA GML, CC0 1.0) ---
// righe: anno,mese,giorno,anno decimale,ppm — i giorni senza misura mancano
const PREINDUSTRIAL = 280;
async function co2() {
  const txt = await getText("https://gml.noaa.gov/webdata/ccgg/trends/co2/co2_daily_mlo.csv");
  const rows = txt.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => {
    const [y, m, d, , v] = l.split(",").map(Number);
    return { t: Date.UTC(y, m - 1, d), date: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, ppm: v };
  }).filter((r) => Number.isFinite(r.ppm) && r.ppm > 0);
  if (!rows.length) throw new Error("nessuna misura valida");
  const last = rows[rows.length - 1];
  const yearAgo = last.t - 365 * 86400000;
  const ref = rows.reduce((b, r) => (Math.abs(r.t - yearAgo) < Math.abs(b.t - yearAgo) ? r : b), rows[0]);
  const refOk = Math.abs(ref.t - yearAgo) <= 10 * 86400000;
  const prevMax = Math.max(...rows.slice(0, -1).map((r) => r.ppm));
  const recent = rows.filter((r) => r.t > last.t - 30 * 86400000);
  const events = [];
  if (last.ppm > prevMax) events.push({ source: "co2", date: last.date, place: "Mauna Loa", value: r1(last.ppm), unit: "ppm, highest daily mean on record" });
  return {
    metrics: {
      ppm: r1(last.ppm),
      date: last.date,
      yoyDelta: refOk ? Math.round((last.ppm - ref.ppm) * 100) / 100 : null,
      mean30: r1(recent.reduce((a, r) => a + r.ppm, 0) / recent.length),
      abovePreindustrial: Math.round((last.ppm / PREINDUSTRIAL - 1) * 100) / 100,
      record: r1(Math.max(prevMax, last.ppm))
    },
    points: recent.map((r) => ({ date: r.date, ppm: r.ppm })),
    events
  };
}

// --- FONTE: disastri naturali (GDACS, EU / UN OCHA, CC BY 4.0) ---
// terremoti, cicloni, alluvioni, vulcani, siccita, incendi; allerta green / orange / red
// orange e red diventano eventi; eventId permette al front di non contare due volte un evento che dura
const HAZARD = { EQ: "earthquake", TC: "cyclone", FL: "flood", VO: "volcano", DR: "drought", WF: "wildfire", TS: "tsunami" };
async function disasters() {
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  const to = ymd(today + 86400000);
  // una chiamata per tipo: la ricerca GDACS restituisce al massimo 100 eventi, gli incendi riempirebbero tutto
  const feats = [], capped = [];
  for (const code of Object.keys(HAZARD)) {
    // la siccita viene aggiornata piu tardi delle altre: con 2 giorni il giro di notte la perde
    const from = ymd(today - (code === "DR" ? 7 : 2) * 86400000);
    // se un tipo non ha eventi GDACS risponde vuoto: vale come zero, non come errore
    const txt = (await getText(`https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=${code}&fromdate=${from}&todate=${to}&alertlevel=green;orange;red`)).trim();
    const j = txt ? JSON.parse(txt) : {};
    const f = Array.isArray(j.features) ? j.features : [];
    if (f.length >= 100) capped.push(HAZARD[code]);
    feats.push(...f);
    await sleep(2000);
  }
  const all = feats.map((f) => {
    const p = f.properties || {};
    const c = (f.geometry && f.geometry.type === "Point") ? f.geometry.coordinates : null;
    const sev = p.severitydata || {};
    return {
      id: `${p.eventtype}-${p.eventid}`,
      type: HAZARD[p.eventtype] || String(p.eventtype || "other").toLowerCase(),
      alert: String(p.alertlevel || "green").toLowerCase(),
      score: Number(p.alertscore) || 0,
      place: String(p.country || p.name || "").split(",").map((s) => s.trim()).filter(Boolean).join(", "),
      lat: c ? r1(c[1]) : null, lon: c ? r1(c[0]) : null,
      from: String(p.fromdate || "").slice(0, 10), to: String(p.todate || "").slice(0, 10),
      severity: sev.severitytext || null
    };
  });
  const n = (a) => all.filter((p) => p.alert === a).length;
  const byType = {};
  all.forEach((p) => { byType[p.type] = (byType[p.type] || 0) + 1; });
  // punti: tutti gli orange e red, poi i green piu recenti, massimo 150
  const grave = all.filter((p) => p.alert !== "green");
  const green = all.filter((p) => p.alert === "green").sort((a, b) => (b.from > a.from ? 1 : -1));
  const points = [...grave, ...green].slice(0, Math.max(150, grave.length));
  return {
    metrics: { total: all.length, green: n("green"), orange: n("orange"), red: n("red"), byType, capped, alertScore: r1(all.reduce((a, p) => a + p.score, 0)) },
    points,
    events: grave.map((p) => ({ source: "disasters", eventId: p.id, date: p.to || p.from, place: p.place, value: p.alert, unit: p.type + (p.severity ? " — " + p.severity : "") }))
  };
}

// --- FONTE (DOSE annuale): morti e dispersi in migrazione, SDG 10.7.3 ---
// IOM Missing Migrants Project (CC BY 4.0), ripubblicato da Our World in Data (CC BY 4.0)
// il CSV ufficiale IOM blocca i download automatici e il servizio ArcGIS IOM oggi non risponde: si passa da OWID
// il dato arriva una volta l'anno: il totale dell'ultimo anno chiuso diventa una razione giornaliera
function csvLine(l) {
  const out = []; let cur = "", q = false;
  for (const ch of l) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur); return out;
}
async function migrants() {
  const txt = await getText("https://ourworldindata.org/grapher/deaths-and-disappearances-during-migration.csv?v=1&csvType=full&useColumnShortNames=true");
  const rows = txt.split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean).slice(1).map(csvLine)
    .map(([entity, code, year, v]) => ({ entity, code, year: Number(year), v: Number(v) }))
    .filter((r) => Number.isFinite(r.year) && Number.isFinite(r.v));
  const world = rows.filter((r) => r.code === "OWID_WRL").sort((a, b) => a.year - b.year);
  if (!world.length) throw new Error("nessun totale mondiale");
  const last = world[world.length - 1], before = world[world.length - 2];
  const days = (last.year % 4 === 0 && last.year % 100 !== 0) || last.year % 400 === 0 ? 366 : 365;
  const perDay = Math.round((last.v / days) * 100) / 100;
  // paesi con codice ISO (niente aggregati OWID), anno piu recente, i dieci con piu vittime
  const countries = rows.filter((r) => r.year === last.year && /^[A-Z]{3}$/.test(r.code) && r.v > 0)
    .sort((a, b) => b.v - a.v).slice(0, 10).map((r) => ({ place: r.entity, code: r.code, value: r.v }));
  return {
    metrics: {
      year: last.year, total: last.v,
      prevYear: before ? before.v : null,
      yoyDelta: before ? last.v - before.v : null,
      perDay,
      sinceFirst: world.reduce((a, r) => a + r.v, 0), firstYear: world[0].year,
      record: Math.max(...world.map((r) => r.v))
    },
    points: [...world.map((r) => ({ year: r.year, value: r.v })), ...countries.map((c) => ({ year: last.year, ...c }))],
    dose: [{ source: "migrants", organ: "blood", flow: "corruption", year: last.year, total: last.v, perDay, unit: "people dead or missing during migration" }]
  };
}

// --- FONTE (DOSE annuale): ampolla — leggi e parita economica delle donne ---
// World Bank, Women, Business and the Law index (CC BY 4.0), ripubblicato da Our World in Data (CC BY 4.0)
// scelta A: agisce sul vetro dell'ampolla, non sul feto
// grazia = paesi che hanno alzato il punteggio (riforme); corruzione = paesi che lo hanno abbassato
// gli anni possono saltare (OWID unisce le edizioni 2024 e 2026): si confronta con l'ultimo anno disponibile prima
async function wbl() {
  const txt = await getText("https://ourworldindata.org/grapher/women-business-and-the-law-index.csv?v=1&csvType=full&useColumnShortNames=true");
  const rows = txt.split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean).slice(1).map(csvLine)
    .map(([entity, code, year, v]) => ({ entity, code, year: Number(year), v: Number(v) }))
    .filter((r) => Number.isFinite(r.year) && Number.isFinite(r.v));
  const world = rows.filter((r) => r.code === "OWID_WRL").sort((a, b) => a.year - b.year);
  if (!world.length) throw new Error("nessuna media mondiale");
  const last = world[world.length - 1], before = world[world.length - 2];
  const byCountry = {};
  rows.filter((r) => /^[A-Z]{3}$/.test(r.code)).forEach((r) => { (byCountry[r.code] = byCountry[r.code] || []).push(r); });
  const changes = [];
  let full = 0, below50 = 0, n = 0;
  for (const list of Object.values(byCountry)) {
    list.sort((a, b) => a.year - b.year);
    const now = list[list.length - 1];
    if (now.year !== last.year) continue;
    n++;
    if (now.v >= 100) full++;
    if (now.v < 50) below50++;
    const prev = list[list.length - 2];
    if (prev && Math.abs(now.v - prev.v) > 0.001)
      changes.push({ place: now.entity, code: now.code, year: now.year, value: r1(now.v), prevYear: prev.year, prev: r1(prev.v), delta: r1(now.v - prev.v) });
  }
  const reforms = changes.filter((c) => c.delta > 0).sort((a, b) => b.delta - a.delta);
  const setbacks = changes.filter((c) => c.delta < 0).sort((a, b) => a.delta - b.delta);
  const days = (last.year % 4 === 0 && last.year % 100 !== 0) || last.year % 400 === 0 ? 366 : 365;
  const per = (x) => Math.round((x / days) * 10000) / 10000;
  return {
    metrics: {
      year: last.year, worldMean: r1(last.v),
      prevYear: before ? before.year : null, prevWorldMean: before ? r1(before.v) : null,
      gapToEquality: r1(100 - last.v),
      countries: n, fullEquality: full, below50,
      reforms: reforms.length, setbacks: setbacks.length
    },
    points: [...world.map((r) => ({ year: r.year, value: r1(r.v) })), ...reforms.map((c) => ({ type: "reform", ...c })), ...setbacks.map((c) => ({ type: "setback", ...c }))],
    dose: [
      { source: "wbl", organ: "glass", flow: "grace", year: last.year, total: reforms.length, perDay: per(reforms.length), unit: "countries that reformed laws on women's economic rights" },
      { source: "wbl", organ: "glass", flow: "corruption", year: last.year, total: setbacks.length, perDay: per(setbacks.length), unit: "countries whose laws on women's economic rights got worse" },
      { source: "wbl", organ: "glass", flow: "corruption", year: last.year, total: r1(100 - last.v), perDay: null, unit: "points missing to legal equality (world mean, steady fog)" }
    ]
  };
}

// --- FONTE: nervi — rete e informazione (Cloudflare Radar, CC BY-NC 4.0) ---
// token nel secret CLOUDFLARE_RADAR_TOKEN: mai nel codice, mai nei log, mai nel file dati
// interruzioni di internet (cause: governo, cavi, guerra, energia, meteo) e paesi piu colpiti da attacchi DDoS
const CF = "https://api.cloudflare.com/client/v4/radar";
async function cfGet(path, tries = 3) {
  const tok = process.env.CLOUDFLARE_RADAR_TOKEN;
  if (!tok) throw new Error("token Cloudflare mancante");
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(CF + path, { headers: { ...UA, Authorization: "Bearer " + tok }, signal: AbortSignal.timeout(90000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.success === false) {
        const msg = (j.errors || []).map((e) => e.message).join("; ").replace(tok, "***");
        throw new Error("HTTP " + r.status + (msg ? " " + msg : ""));
      }
      return j.result;
    } catch (e) { last = e; if (i < tries) await sleep(String(e.message).includes("429") ? 65000 : 5000 * i); }
  }
  throw last;
}
async function network() {
  const res = await cfGet("/annotations/outages?dateRange=7d&limit=200&format=json");
  const outages = (res.annotations || []).map((a) => ({
    id: "cf-outage-" + a.id,
    cause: String((a.outage && a.outage.outageCause) || "UNKNOWN").toLowerCase(),
    kind: String((a.outage && a.outage.outageType) || "").toLowerCase(),
    // se l'interruzione riguarda un solo operatore il paese sta nei dettagli dell'operatore
    places: [...new Set([...(a.locationsDetails || []).map((l) => l.name),
      ...(a.asnsDetails || []).flatMap((n) => [].concat(n.locations || []).map((l) => l && l.name))].filter(Boolean))],
    codes: a.locations || [],
    networks: (a.asnsDetails || []).map((n) => n.name).filter(Boolean).slice(0, 5),
    scope: a.scope || null,
    from: String(a.startDate || "").slice(0, 10),
    to: a.endDate ? String(a.endDate).slice(0, 10) : null
  }));
  const byCause = {};
  outages.forEach((o) => { byCause[o.cause] = (byCause[o.cause] || 0) + 1; });
  const ongoing = outages.filter((o) => !o.to);
  const since = new Date(today - 2 * 86400000).toISOString().slice(0, 10);
  const fresh = outages.filter((o) => !o.to || o.from >= since);
  // attacchi: se una delle due chiamate fallisce la fonte resta valida, il buco si segna in attackErrors
  const top = async (layer) => {
    const r = await cfGet(`/attacks/${layer}/top/locations/target?dateRange=1d&limit=10&format=json`);
    return (r.top_0 || []).map((t) => ({ layer, code: t.targetCountryAlpha2 || t.clientCountryAlpha2 || null, place: t.targetCountryName || t.clientCountryName || null, share: Number(t.value) }));
  };
  const attacks = [], attackErrors = [];
  for (const layer of ["layer3", "layer7"]) {
    try { attacks.push(...await top(layer)); } catch (e) { attackErrors.push(layer + ": " + String(e.message || e)); }
    await sleep(1000);
  }
  const first = (l) => attacks.find((a) => a.layer === l) || null;
  return {
    metrics: {
      outages7d: outages.length, ongoing: ongoing.length, byCause,
      governmentDirected: byCause.government_directed || 0,
      topL3: first("layer3"), topL7: first("layer7"),
      attackErrors
    },
    points: [...outages.map((o) => ({ type: "outage", ...o })), ...attacks.map((a) => ({ type: "attack", ...a }))],
    events: fresh.map((o) => ({ source: "network", eventId: o.id, date: o.to || o.from, place: o.places.join(", ") || o.networks.join(", ") || o.scope || "", value: o.cause, unit: "internet outage" + (o.kind ? " — " + o.kind : "") + (o.to ? "" : " — ongoing") }))
  };
}

// --- FONTE: grazia — nuove cure autorizzate in Europa (European Medicines Agency, riuso libero citando la fonte) ---
// conta solo una sostanza che entra nel registro EMA per la prima volta: niente generici, biosimilari, nuove marche
// EMA puo pubblicare con ritardo: finestra di 45 giorni, l'id permette al front di non contare due volte
async function ema() {
  const j = await getJSON("https://www.ema.europa.eu/it/media/67423");
  const all = Array.isArray(j) ? j : Object.values(j).find(Array.isArray);
  if (!all || !all.length) throw new Error("nessun medicinale nel file");
  const iso = (s) => (/^\d{2}\/\d{2}\/\d{4}$/.test(String(s || "")) ? s.split("/").reverse().join("-") : "");
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const yes = (v) => norm(v) === "yes";
  const list = all.filter((m) => norm(m.category) === "human").map((m) => ({
    id: String(m.ema_product_number || ""), name: String(m.name_of_medicine || ""), status: norm(m.medicine_status),
    area: String(m.therapeutic_area_mesh || "").split(";").map((s) => s.trim()).filter(Boolean).join(";"),
    subs: [m.active_substance, m.international_non_proprietary_name_common_name].map((s) => norm(s).split(/\s*[\/,;+]\s*|\s+and\s+/).filter(Boolean)).filter((p) => p.length),
    copy: yes(m.generic) || yes(m.biosimilar), date: iso(m.marketing_authorisation_date)
  })).filter((m) => m.id && m.date);
  if (!list.length) throw new Error("nessuna data di autorizzazione");
  // una combinazione conta solo se porta almeno una sostanza mai vista
  // prima autorizzazione di ogni sostanza, qualunque sia oggi lo stato di quel medicinale
  list.sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1));
  const seen = new Set();
  for (const m of list) { m.first = !m.copy && m.subs.length > 0 && m.subs.every((p) => p.some((s) => !seen.has(s))); m.subs.flat().forEach((s) => seen.add(s)); }
  const cures = list.filter((m) => m.first && m.status === "authorised");
  const from = new Date(today - 45 * 86400000).toISOString().slice(0, 10), year = String(now.getUTCFullYear());
  const fresh = cures.filter((m) => m.date >= from);
  return {
    metrics: { year: Number(year), newThisYear: cures.filter((m) => m.date.startsWith(year)).length, new45d: fresh.length, last: cures.length ? cures[cures.length - 1].date : null },
    points: cures.slice(-30).map((m) => ({ id: m.id, name: m.name, date: m.date, area: m.area })),
    events: fresh.map((m) => ({ source: "ema", eventId: m.id, date: m.date, place: "European Union", value: m.name, unit: "new medicine authorised — " + (m.area || "area not given") }))
  };
}

// ===================== LE FONTI DEL 31 DIC 2026: guerre, fame, poverta, aria, epidemie, aiuti =====================
const DAYMS = 86400000;
const ymd = (t) => new Date(t).toISOString().slice(0, 10);
// primo giorno che conta per la gestazione in corso: la vigilia, perche i suoi fatti agiscono al giorno 0
const START = (diff < 0 ? DAY0 : DAY0 + Math.floor(diff / LEN) * LEN * DAYMS) - DAYMS;
const LEDGER = "data/ledger.json";
const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : { v: 1, day0: "2026-12-26", days: {} };
// giorni della gestazione a cui manca un fatto che arriva tardi: si completano appena la fonte lo pubblica
function missing(field, back) {
  const out = [];
  for (let t = Math.max(START, today - back * DAYMS); t <= today; t += DAYMS) {
    const e = ledger.days[ymd(t)];
    if (t === today || (e && !(field in e))) out.push(ymd(t));
  }
  return out;
}
// lettore CSV vero: i testi UCDP e OCHA contengono virgolette e a capo
function csvRows(txt) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\n") { row.push(cur.replace(/\r$/, "")); cur = ""; if (row.length > 1 || row[0]) rows.push(row); row = []; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
function csvObjects(txt, need) {
  const rows = csvRows(txt.replace(/^\uFEFF/, "")), head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const lost = need.filter((n) => !head.includes(n));
  if (lost.length) throw new Error("colonne mancanti: " + lost.join(", ") + " — trovate: " + head.join(", ").slice(0, 300));
  // HDX mette nella seconda riga i codici HXL (#...)
  return rows.filter((r) => !String(r[0]).startsWith("#") && !r.some((c) => c.startsWith("#date"))).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}
// ISO3 : FIPS : nome. GDELT usa ISO3 per chi agisce e FIPS per il luogo
const NATIONS = Object.fromEntries(("AFG:AF:Afghanistan ALB:AL:Albania DZA:AG:Algeria AGO:AO:Angola ARG:AR:Argentina ARM:AM:Armenia AUS:AS:Australia AUT:AU:Austria AZE:AJ:Azerbaijan BHR:BA:Bahrain BGD:BG:Bangladesh BLR:BO:Belarus BEL:BE:Belgium BEN:BN:Benin BOL:BL:Bolivia BIH:BK:Bosnia-Herzegovina BWA:BC:Botswana BRA:BR:Brazil BGR:BU:Bulgaria BFA:UV:Burkina_Faso BDI:BY:Burundi KHM:CB:Cambodia CMR:CM:Cameroon CAN:CA:Canada CAF:CT:Central_African_Republic TCD:CD:Chad CHL:CI:Chile CHN:CH:China COL:CO:Colombia COM:CN:Comoros COG:CF:Congo COD:CG:DR_Congo CRI:CS:Costa_Rica CIV:IV:Ivory_Coast HRV:HR:Croatia CUB:CU:Cuba CYP:CY:Cyprus CZE:EZ:Czechia DNK:DA:Denmark DJI:DJ:Djibouti DOM:DR:Dominican_Republic ECU:EC:Ecuador EGY:EG:Egypt SLV:ES:El_Salvador GNQ:EK:Equatorial_Guinea ERI:ER:Eritrea EST:EN:Estonia SWZ:WZ:Eswatini ETH:ET:Ethiopia FIN:FI:Finland FRA:FR:France GAB:GB:Gabon GMB:GA:Gambia GEO:GG:Georgia DEU:GM:Germany GHA:GH:Ghana GRC:GR:Greece GRL:GL:Greenland GTM:GT:Guatemala GIN:GV:Guinea GNB:PU:Guinea-Bissau GUY:GY:Guyana HTI:HA:Haiti HND:HO:Honduras HUN:HU:Hungary ISL:IC:Iceland IND:IN:India IDN:ID:Indonesia IRN:IR:Iran IRQ:IZ:Iraq IRL:EI:Ireland ISR:IS:Israel ITA:IT:Italy JAM:JM:Jamaica JPN:JA:Japan JOR:JO:Jordan KAZ:KZ:Kazakhstan KEN:KE:Kenya PRK:KN:North_Korea KOR:KS:South_Korea KWT:KU:Kuwait KGZ:KG:Kyrgyzstan LAO:LA:Laos LVA:LG:Latvia LBN:LE:Lebanon LSO:LT:Lesotho LBR:LI:Liberia LBY:LY:Libya LTU:LH:Lithuania LUX:LU:Luxembourg MDG:MA:Madagascar MWI:MI:Malawi MYS:MY:Malaysia MLI:ML:Mali MLT:MT:Malta MRT:MR:Mauritania MEX:MX:Mexico MDA:MD:Moldova MNG:MG:Mongolia MNE:MJ:Montenegro MAR:MO:Morocco MOZ:MZ:Mozambique MMR:BM:Myanmar NAM:WA:Namibia NPL:NP:Nepal NLD:NL:Netherlands NZL:NZ:New_Zealand NIC:NU:Nicaragua NER:NG:Niger NGA:NI:Nigeria MKD:MK:North_Macedonia NOR:NO:Norway OMN:MU:Oman PAK:PK:Pakistan PSE:GZ|WE:Palestine PAN:PM:Panama PNG:PP:Papua_New_Guinea PRY:PA:Paraguay PER:PE:Peru PHL:RP:Philippines POL:PL:Poland PRT:PO:Portugal QAT:QA:Qatar ROM:RO:Romania ROU:RO:Romania RUS:RS:Russia RWA:RW:Rwanda SAU:SA:Saudi_Arabia SEN:SG:Senegal SRB:RI:Serbia SLE:SL:Sierra_Leone SGP:SN:Singapore SVK:LO:Slovakia SVN:SI:Slovenia SOM:SO:Somalia ZAF:SF:South_Africa SSD:OD:South_Sudan ESP:SP:Spain LKA:CE:Sri_Lanka SDN:SU:Sudan SUR:NS:Suriname SWE:SW:Sweden CHE:SZ:Switzerland SYR:SY:Syria TWN:TW:Taiwan TJK:TI:Tajikistan TZA:TZ:Tanzania THA:TH:Thailand TLS:TT:Timor-Leste TMP:TT:Timor-Leste TGO:TO:Togo TTO:TD:Trinidad_and_Tobago TUN:TS:Tunisia TUR:TU:Turkey TKM:TX:Turkmenistan UGA:UG:Uganda UKR:UP:Ukraine ARE:AE:United_Arab_Emirates GBR:UK:United_Kingdom USA:US:United_States URY:UY:Uruguay UZB:UZ:Uzbekistan VEN:VE:Venezuela VNM:VM:Vietnam YEM:YM:Yemen ZMB:ZA:Zambia ZWE:ZI:Zimbabwe")
  .split(" ").map((s) => { const [iso, fips, n] = s.split(":"); return [iso, { fips: fips.split("|"), name: n.replace(/_/g, " ") }]; }));
const plain = (n) => { const s = String(n || "").replace(/\s*\(.*?\)/g, "").trim(); return ({ "United States of America": "United States", "Kingdom of eSwatini": "Eswatini", "Türkiye": "Turkey" })[s] || s; };

// --- FONTE: guerre (UCDP Candidate Events, Uppsala, CC BY 4.0) ---
// i morti di un mese escono intorno al 20 del mese dopo: con 60 giorni di ritardo ogni giorno riceve il SUO giorno di guerra, mai una media
// un evento che dura piu giorni si divide in parti uguali; conta solo cio che ha almeno un morto
const WAR_LAG = 60;
const UCDP = "https://ucdp.uu.se/downloads/candidateged/GEDEvent_v";
const ucdpFiles = {};
async function getFile(url) {   // null se il file non esiste ancora
  try { return await getText(url, 1); } catch (e) { if (/HTTP 404/.test(e.message)) return null; await sleep(5000); try { return await getText(url, 2); } catch (e2) { if (/HTTP 404/.test(e2.message)) return null; throw e2; } }
}
async function ucdpMonth(y, m) {
  const yy = String(y).slice(2), key = yy + "-" + m;
  if (key in ucdpFiles) return ucdpFiles[key];
  const names = [`${yy}_0_${m}`, ...[3, 6, 9, 12].filter((q) => q >= m).reverse().map((q) => `${yy}_01_${yy}_${String(q).padStart(2, "0")}`)];
  for (const v of names) {
    const k = "file:" + v;
    if (!(k in ucdpFiles)) {
      const txt = await getFile(UCDP + v + ".csv");
      ucdpFiles[k] = !txt || /^\s*</.test(txt) ? null : csvObjects(txt, ["id", "best", "deaths_civilians", "country", "date_start", "date_end"])
        .map((r) => ({ id: r.id, best: Number(r.best) || 0, civ: Number(r.deaths_civilians) || 0, place: plain(r.country), a: Date.parse(r.date_start.slice(0, 10) + "T00:00:00Z"), b: Date.parse(r.date_end.slice(0, 10) + "T00:00:00Z") }))
        .filter((r) => r.best > 0 && r.a <= r.b);
    }
    if (ucdpFiles[k]) return (ucdpFiles[key] = { version: v.replace(/_/g, "."), rows: ucdpFiles[k] });
  }
  return (ucdpFiles[key] = null);
}
function warDay(rows, t) {
  let n = 0, civ = 0; const by = {};
  for (const r of rows) if (r.a <= t && t <= r.b) { const d = (r.b - r.a) / DAYMS + 1; n += r.best / d; civ += r.civ / d; by[r.place] = (by[r.place] || 0) + r.best / d; }
  return { n: Math.round(n), civ: Math.round(civ), by: Object.entries(by).sort((a, b) => b[1] - a[1]) };
}
function warMonth(rows, y, m) {
  const tot = { n: 0, civ: 0, by: {} };
  const a = Date.UTC(y, m - 1, 1), b = Date.UTC(y, m, 0);
  for (const r of rows) { const o = (Math.min(b, r.b) - Math.max(a, r.a)) / DAYMS + 1; if (o <= 0) continue; const f = o / ((r.b - r.a) / DAYMS + 1); tot.n += r.best * f; tot.civ += r.civ * f; tot.by[r.place] = (tot.by[r.place] || 0) + r.best * f; }
  return { n: Math.round(tot.n), civ: Math.round(tot.civ), by: Object.entries(tot.by).map(([k, v]) => [k, Math.round(v)]).sort((x, z) => z[1] - x[1]) };
}
let warNow = null;   // paesi gia contati da UCDP nell'ultimo mese uscito
async function war() {
  const fill = {}, yearly = {};
  let lastFacts = null;
  for (const k of missing("war", 45)) {
    const t = Date.parse(k + "T00:00:00Z") - WAR_LAG * DAYMS, d = new Date(t), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    const f = await ucdpMonth(y, m);
    if (!f) continue;
    if (!(m in yearly)) {   // stesso mese, un anno prima, stesso tipo di file: solo cosi il confronto e onesto
      const n = warMonth(f.rows, y, m).n, p = await ucdpMonth(y - 1, m), monthly = (x) => x && /^\d\d\.0\.\d+$/.test(x.version);
      yearly[m] = [n, monthly(f) && monthly(p) ? warMonth(p.rows, y - 1, m).n : null];
    }
    const w = warDay(f.rows, t);
    fill[k] = lastFacts = [ymd(t), w.n, w.civ, w.by.length, w.by.filter((x) => x[1] >= 0.5).slice(0, 8).map(([p, n]) => [p, Math.round(n)]), ...yearly[m]];
  }
  // l'ultimo mese uscito: serve a non contare due volte e a mostrare lo stato delle guerre
  let y = now.getUTCFullYear(), m = now.getUTCMonth(), f = null;
  for (let i = 0; i < 4 && !f; i++) { if (m < 1) { m += 12; y--; } f = await ucdpMonth(y, m); if (!f) m--; }
  if (!f) throw new Error("nessun file UCDP trovato");
  const M = warMonth(f.rows, y, m);
  if (!M.n) throw new Error("nessun morto nell'ultimo mese: file da controllare");
  warNow = Object.fromEntries(M.by);
  return {
    metrics: { month: `${y}-${String(m).padStart(2, "0")}`, version: f.version, deaths: M.n, civilians: M.civ, countries: M.by.length, today: lastFacts },
    points: M.by.map(([place, value]) => ({ place, value })), fill: { war: fill }
  };
}

// --- FONTE: attacchi aerei tra Stati che il conto dei morti non vede ancora (GDELT 1.0, uso libero citando) ---
// GDELT legge i giornali da solo e sbaglia: passa solo cio che supera tutti i filtri. Vale poco e si chiama "reported"
const RAID = { sources: 50, counted: 25 };
async function gdeltDay(day) {
  let r;
  for (let i = 0; ; i++) { try { r = await fetch(`http://data.gdeltproject.org/events/${day.replace(/-/g, "")}.export.CSV.zip`, { headers: UA, signal: AbortSignal.timeout(120000) }); break; } catch (e) { if (i >= 2) throw e; await sleep(5000); } }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("GDELT HTTP " + r.status);
  const z = Buffer.from(await r.arrayBuffer());
  const cd = z.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  if (cd < 0) throw new Error("GDELT: zip non valido");
  const size = z.readUInt32LE(cd + 20), at = z.readUInt32LE(cd + 42), start = at + 30 + z.readUInt16LE(at + 26) + z.readUInt16LE(at + 28);
  const txt = inflateRawSync(z.subarray(start, start + size)).toString("utf8"), D = day.replace(/-/g, ""), pairs = {};
  for (const l of txt.split("\n")) {
    const c = l.split("\t");
    if (c.length < 58 || c[27] !== "195" || c[1] !== D || c[25] !== "1") continue;       // raid aereo, di quel giorno, notizia principale
    const A = NATIONS[c[7]], B = NATIONS[c[17]];
    if (!A || !B || A.name === B.name || !B.fips.includes(c[51])) continue;                // due Stati, e il luogo e il paese colpito
    const p = (pairs[c[7] + ">" + c[17]] ||= { by: A.name, on: B.name, max: 0, sum: 0, rows: 0, places: {}, url: "" }), n = Number(c[32]) || 0;
    if (n > p.max) { p.max = n; p.url = c[57]; }
    p.sum += n; p.rows++; p.places[c[50]] = (p.places[c[50]] || 0) + n;
  }
  return pairs;
}
async function raidsOn(day, trace) {
  const pairs = await gdeltDay(day);
  if (!pairs) return null;
  const out = [], yearAgo = ymd(Date.UTC(+day.slice(0, 4) - 1, +day.slice(5, 7) - 1, +day.slice(8)));
  let old = null;
  for (const [id, p] of Object.entries(pairs).sort((a, b) => b[1].max - a[1].max)) {
    let why = "";
    if (p.max < RAID.sources) why = "poche fonti";
    else if (warNow && (warNow[p.on] || 0) >= RAID.counted) why = "gia nel conto UCDP";
    else {   // un anniversario (Pearl Harbor) torna ogni anno nello stesso giorno: una guerra nuova no
      old ||= (await gdeltDay(yearAgo)) || {};
      if (old[id] && old[id].max >= RAID.sources / 2) why = "anniversario";
    }
    if (trace) trace.push({ day, id, ...p, why });
    if (!why) out.push([`RAID-${day}-${id}`, p.by, p.on, p.max]);
  }
  return out;
}
async function raids() {
  if (!warNow) { const o = prevSources.war; if (o && o.points) warNow = Object.fromEntries(o.points.map((p) => [p.place, p.value])); }
  if (!warNow) throw new Error("manca il conto UCDP: senza non si puo filtrare");
  const fill = {}, events = []; let read = 0;
  for (const k of missing("raid", 10)) {
    if (k === ymd(today)) continue;   // il file del giorno esce la mattina dopo
    let l = await raidsOn(k);
    if (!l) continue;
    // i giornali parlano di un attacco per giorni: la stessa coppia di Paesi vale una volta ogni 7 giorni
    const week = Array.from({ length: 6 }, (_, i) => ymd(Date.parse(k + "T00:00:00Z") - (i + 1) * DAYMS)).flatMap((d) => fill[d] || (ledger.days[d] && ledger.days[d].raid) || []);
    l = l.filter((x) => !week.some((w) => w[1] === x[1] && w[2] === x[2]));
    read++; fill[k] = l;
    l.forEach((x) => events.push({ source: "raids", eventId: x[0], date: k, place: x[2], value: x[1], unit: "air raid reported by the press, " + x[3] + " sources" }));
  }
  const kept = Object.entries(ledger.days).filter(([k]) => k >= ymd(START)).flatMap(([k, e]) => e.raid || []);
  return { metrics: { daysRead: read, reported: kept.length + events.length }, points: [...kept, ...Object.values(fill).flat()].slice(-30).map((x) => ({ id: x[0], by: x[1], on: x[2], sources: x[3] })), events, fill: { raid: fill } };
}

// --- FONTE: la condizione umana (Banca Mondiale, CC BY 4.0) ---
// il livello e danno, il miglioramento di un anno e grazia: i due numeri escono qui, i pesi stanno nel front
const WORLD = [
  // chiave, codice, tipo: share = quota di chi manca; gap = 100 meno la copertura; deaths = morti in un anno; people = persone, in quota della popolazione
  ["child", "SH.DTH.MORT", "deaths"], ["stunted", "SH.STA.STNT.ME.ZS", "share"], ["hungry", "SN.ITK.DEFC.ZS", "share"], ["poor", "SI.POV.DDAY", "share"],
  ["fled", "SM.POP.FDIP", "people"], ["novax", "SH.IMM.IDPT", "gap"], ["water", "SH.H2O.SMDW.ZS", "gap"]
];
async function world() {
  const wb = async (code) => {
    const j = await getJSON(`https://api.worldbank.org/v2/country/WLD/indicator/${code}?format=json&per_page=80`);
    const l = (Array.isArray(j) && Array.isArray(j[1]) ? j[1] : []).filter((r) => r.value != null).map((r) => [Number(r.date), Number(r.value)]).sort((a, b) => b[0] - a[0]);
    if (!l.length) throw new Error("nessun valore per " + code);
    return l;
  };
  const old = (prevSources.world && prevSources.world.metrics && prevSources.world.metrics.facts) || [], failed = [];
  let pop = null;
  const facts = [];
  for (const [key, code, kind] of WORLD) {
    try {
      const [a, b] = await wb(code), r2 = (x) => Math.round(x * 100) / 100;
      // confronto solo con l'anno subito prima: un salto di piu anni non e il miglioramento di un anno
      const p = b && b[0] === a[0] - 1 ? b[1] : null;
      let v = a[1], q = p;
      if (kind === "gap") { v = r2(100 - v); q = q == null ? null : r2(100 - q); }
      else if (kind === "share") { v = r2(v); q = q == null ? null : r2(q); }
      else if (kind === "people") {
        pop ||= Object.fromEntries(await wb("SP.POP.TOTL"));
        const P = (y) => pop[y] || pop[Math.max(...Object.keys(pop).map(Number))];
        v = r2((v / P(a[0])) * 100); q = q == null ? null : r2((q / P(b[0])) * 100);
      }
      facts.push([key, a[0], v, q]);
    } catch (e) { failed.push(code + ": " + e.message); const o = old.find((f) => f[0] === key); if (o) facts.push(o); }
    await sleep(500);
  }
  if (failed.length === WORLD.length) throw new Error(failed[0]);
  return { metrics: { facts, failed }, points: facts.map(([k, year, value, before]) => ({ indicator: WORLD.find((w) => w[0] === k)[1], key: k, year, value, before })) };
}

// --- FONTE: l'aria che respiriamo (Open-Meteo Air Quality, dati CAMS, CC BY 4.0): PM2.5 nelle 22 citta sentinella ---
async function air() {
  const j = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${POINTS.map((p) => p[1]).join(",")}&longitude=${POINTS.map((p) => p[2]).join(",")}&hourly=pm2_5&past_days=7&forecast_days=1`);
  const arr = Array.isArray(j) ? j : [j], days = {};
  arr.forEach((loc, i) => {
    const s = {};
    loc.hourly.time.forEach((t, h) => { const v = loc.hourly.pm2_5[h], d = t.slice(0, 10); if (v != null) (s[d] ||= []).push(v); });
    for (const [d, l] of Object.entries(s)) if (l.length >= 18 && d < ymd(today)) (days[d] ||= []).push([POINTS[i][0], r1(l.reduce((a, b) => a + b, 0) / l.length)]);
  });
  const fill = {}; let last = null;
  for (const k of missing("air", 7)) { const d = ymd(Date.parse(k + "T00:00:00Z") - DAYMS), l = days[d]; if (l && l.length >= 15) { fill[k] = [r1(l.reduce((a, x) => a + x[1], 0) / l.length), l.filter((x) => x[1] >= 75)]; if (k === ymd(today)) last = [d, l]; } }
  if (!last) throw new Error("manca il giorno di ieri");
  return {
    metrics: { date: last[0], meanPm25: fill[ymd(today)][0], aboveGuideline: last[1].filter((x) => x[1] > 15).length, aboveInterim1: fill[ymd(today)][1].length, cities: last[1].length },
    points: last[1].map(([name, pm25]) => ({ name, date: last[0], pm25 })), fill: { air: fill }
  };
}

// --- FONTE: catastrofe alimentare (IPC via HDX) --- paesi con persone in fase 5, la piu grave
// la fame cronica sta gia nella razione della Banca Mondiale: qui passa solo l'emergenza, una volta per analisi
async function hdxFile(id, re) {
  const j = await getJSON("https://data.humdata.org/api/3/action/package_show?id=" + id);
  const r = ((j.result && j.result.resources) || []).find((x) => re.test(x.url || "") || re.test(x.name || ""));
  if (!r) throw new Error("file non trovato in " + id);
  return { txt: await getText(r.download_url || r.url), license: j.result.license_title, modified: String(r.last_modified || "").slice(0, 10) };
}
async function famine() {
  const f = await hdxFile("global-acute-food-insecurity-country-data", /ipc_global_national_long_latest\.csv/);
  const rows = csvObjects(f.txt, ["date of analysis", "country", "validity period", "from", "to", "phase", "number"]);
  const T = (s) => Date.parse(/^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10) + "T00:00:00Z" : s + " UTC"), best = {};
  for (const r of rows) {
    if (r.phase !== "5" || !(T(r.from) <= today && today <= T(r.to))) continue;
    const o = best[r.country]; if (!o || /current/i.test(r["validity period"])) best[r.country] = r;
  }
  const list = Object.values(best).map((r) => { const n = NATIONS[r.country]; return { id: `IPC-${r.country}-${isNaN(T(r["date of analysis"])) ? r["date of analysis"] : ymd(T(r["date of analysis"]))}`, place: n ? n.name : r.country, people: Math.round(Number(r.number) || 0), from: r.from, to: r.to }; })
    .filter((r) => r.people > 0).sort((a, b) => b.people - a.people);
  return {
    metrics: { modified: f.modified, license: f.license, countries: list.length, people: list.reduce((a, r) => a + r.people, 0), valid: new Set(rows.filter((r) => T(r.from) <= today && today <= T(r.to)).map((r) => r.country)).size },
    points: list, events: list.map((r) => ({ source: "famine", eventId: r.id, date: ymd(today), place: r.place, value: r.people, unit: "people in food catastrophe (IPC phase 5)" }))
  };
}

// --- FONTE: aiuti umanitari (OCHA FTS via HDX, CC BY-IGO) --- grazia: la quota del bisogno coperta nell'ultimo anno chiuso
async function aid() {
  const f = await hdxFile("global-requirements-and-funding-data", /fts_requirements_funding_global\.csv/);
  const rows = csvObjects(f.txt, ["id", "year", "requirements", "funding"]), year = now.getUTCFullYear() - 1;
  // un piano regionale compare una volta per paese: si conta una volta sola; i fondi fuori piano non hanno un bisogno a cui rispondere
  const of = (y) => { const seen = new Set(); let need = 0, got = 0; for (const r of rows) { const n = Number(r.requirements) || 0; if (Number(r.year) !== y || !r.id || !n || seen.has(r.id)) continue; seen.add(r.id); need += n; got += Number(r.funding) || 0; } return { year: y, plans: seen.size, need: Math.round(need), got: Math.round(got), share: need ? Math.round((got / need) * 1000) / 10 : null }; };
  const a = of(year), b = of(year - 1);
  if (!a.share) throw new Error("nessun piano per il " + year);
  return { metrics: { modified: f.modified, ...a, previous: b }, points: [a, b, of(year + 1)] };
}

// --- FONTE: epidemie (OMS, Disease Outbreak News) --- solo malattia, paese, data e collegamento; mai il testo dell'OMS
const PLAGUE = /influenza|mers|middle east respiratory|sars|covid|pneumon|diphther|pertussis|whooping|measles|plague|legionell|ebola|marburg|dengue|yellow fever|malaria|lassa|crimean|hantavirus|oropouche|rift valley|chikungunya|west nile|sudan virus|bundibugyo|haemorrhagic|hemorrhagic|cholera|typhoid|hepatitis|shigell|salmonell|listeri|coli|botul|mening|nipah|hendra|polio|rabies|encephal|zika|mpox|monkeypox|smallpox|anthrax|streptococ|leishman/i;
async function outbreaks() {
  // l'elenco dell'OMS puo arrivare in ordine sparso: si accetta solo una risposta davvero ordinata o davvero filtrata, altrimenti si legge tutto
  const from = ymd(today - 45 * DAYMS), D = (x) => String(x.PublicationDateAndTime || x.PublicationDate || "").slice(0, 10);
  const pick = "$select=Title,OverrideTitle,UseOverrideTitle,UrlName,DonId,PublicationDate,PublicationDateAndTime";
  const get = async (u) => { const j = await getJSON(u, 2); return (Array.isArray(j) ? j : j.value || []).filter((x) => D(x)); };
  const sorted = (l) => l.length >= 10 && l.every((x, i) => !i || D(l[i - 1]) >= D(x)) && D(l[0]) >= from;
  const cut = (l) => l.length >= 1 && l.length < 200 && l.every((x) => D(x) >= from);
  let l = null, how = ""; const tried = [];
  for (const hub of ["news", "hubs"]) {
    const base = `https://www.who.int/api/${hub}/diseaseoutbreaknews?sf_culture=en&`;
    for (const [n, q, ok] of [["ordine", "$orderby=PublicationDateAndTime%20desc&$top=50&" + pick, sorted], ["filtro", `$filter=PublicationDateAndTime%20ge%20${from}T00:00:00Z&` + pick, cut], ["ordine semplice", "$orderby=PublicationDateAndTime%20desc", sorted]]) {
      if (l) break;
      try { const r = await get(base + q); tried.push(`${hub} ${n}: ${r.length}, prima ${r[0] ? D(r[0]) : "-"}`); if (ok(r)) { l = r; how = hub + ", " + n; } } catch (e) { tried.push(`${hub} ${n}: ${e.message}`); }
    }
  }
  if (!l) {   // tutto l'elenco, a pagine
    l = []; how = "pagine";
    for (let p = 0; p < 120; p++) { const r = await get(`https://www.who.int/api/news/diseaseoutbreaknews?sf_culture=en&$skip=${p * 50}&$top=50&${pick}`); if (!r.length || l.some((x) => x.UrlName === r[0].UrlName)) break; l.push(...r); await sleep(300); }
    tried.push("pagine: " + l.length);
    if (l.length <= 50) throw new Error("elenco OMS incompleto — " + tried.join("; "));
  }
  const all = l.map((x) => ({ don: String(x.DonId || x.UrlName || x.Id || ""), title: String((x.UseOverrideTitle !== false && x.OverrideTitle) || x.Title || "").replace(/\s+/g, " ").trim(), date: String(x.PublicationDateAndTime || x.PublicationDate || "").slice(0, 10), url: String(x.UrlName || "") })).filter((x) => x.title && x.date).sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!all.length) throw new Error("nessuna voce");
  if (all[0].date < from) throw new Error("elenco vecchio, ultima voce " + all[0].date + " — " + tried.join("; "));
  const out = all.filter((x) => PLAGUE.test(x.title)).map((x) => {
    let [d, ...c] = x.title.split(/\s*[-–—]\s+|\s+[-–—]\s*/);
    // titoli senza spazi: "Nipah virus infection-India"
    const m = !c.length && x.title.match(/^(.+\S)[-–—]([A-Z][^-–—]+)$/); if (m && !/Crimean$/.test(m[1])) { d = m[1]; c = [m[2]]; }
    return { ...x, disease: d.trim(), place: c.join(", ").trim() };
  });
  const fresh = out.filter((x) => x.date >= from);
  return {
    metrics: { last: all[0].date, how, read: all.length, outbreaks: out.length, new45d: fresh.length, leftOut: all.filter((x) => !PLAGUE.test(x.title)).slice(0, 10).map((x) => x.title) },
    points: out.slice(0, 30).map((x) => ({ id: x.don, date: x.date, disease: x.disease, place: x.place, url: x.url ? "https://www.who.int/emergencies/disease-outbreak-news/item/" + x.url : null })),
    // ogni bollettino e un fatto: l'OMS scrive solo quando qualcosa e successo
    events: fresh.map((x) => ({ source: "outbreaks", eventId: "DON-" + (x.don || x.title).replace(/[^A-Za-z0-9]+/g, "-"), date: x.date, place: x.place, value: x.disease, unit: "disease outbreak reported by WHO" }))
  };
}

// --- registro delle fonti: ognuna fallisce da sola, mai il job intero ---
const SOURCES = {
  heat: { fn: heat, license: "CC BY 4.0", credit: "Weather data by Open-Meteo.com (ERA5 baseline 1991-2020; anomalies computed by IN/UTERO)", url: "https://open-meteo.com/" },
  co2: { fn: co2, license: "CC0 1.0", credit: "Atmospheric CO2 at Mauna Loa Observatory (Maunakea Dec 2022 - Jul 2023), NOAA Global Monitoring Laboratory (Lan, Tans & Thoning) and Scripps Institution of Oceanography (Keeling)", url: "https://gml.noaa.gov/ccgg/trends/" },
  disasters: { fn: disasters, license: "CC BY 4.0", credit: "Global Disaster Alert and Coordination System, GDACS (European Union / UN OCHA)", url: "https://www.gdacs.org/" },
  migrants: { fn: migrants, license: "CC BY 4.0", credit: "IOM's Missing Migrants Project (SDG 10.7.3), processed by Our World in Data; daily ration computed by IN/UTERO", url: "https://missingmigrants.iom.int/" },
  wbl: { fn: wbl, license: "CC BY 4.0", credit: "World Bank, Women, Business and the Law (SG.LAW.INDX), processed by Our World in Data; reforms, setbacks and daily ration computed by IN/UTERO", url: "https://wbl.worldbank.org/" },
  ema: { fn: ema, license: "Reuse allowed with source acknowledged (EMA legal notice)", credit: "European Medicines Agency (EMA), medicines data; first authorisations of a substance selected by IN/UTERO", url: "https://www.ema.europa.eu/en/about-us/about-website/download-website-data-json-data-format" },
  war: { fn: war, license: "CC BY 4.0", credit: "Uppsala Conflict Data Program (UCDP), Candidate Events Dataset (Hegre, Croicu, Eck & Hogbladh 2020); daily totals computed by IN/UTERO", url: "https://ucdp.uu.se/downloads/" },
  raids: { fn: raids, license: "Free use with citation (GDELT terms of use)", credit: "The GDELT Project (gdeltproject.org), event database 1.0; machine-read press, filtered by IN/UTERO", url: "https://www.gdeltproject.org/" },
  world: { fn: world, license: "CC BY 4.0", credit: "World Bank, World Development Indicators (UNICEF, WHO, FAO, UNHCR and World Bank estimates); shares computed by IN/UTERO", url: "https://data.worldbank.org/" },
  air: { fn: air, license: "CC BY 4.0", credit: "Air quality by Open-Meteo.com, generated using Copernicus Atmosphere Monitoring Service (CAMS) information 2026", url: "https://open-meteo.com/en/docs/air-quality-api" },
  famine: { fn: famine, license: "CC0 (Public Domain / No restrictions)", credit: "Integrated Food Security Phase Classification (IPC), via the Humanitarian Data Exchange (HDX)", url: "https://data.humdata.org/dataset/global-acute-food-insecurity-country-data" },
  aid: { fn: aid, license: "CC BY 3.0 IGO", credit: "UN OCHA Financial Tracking Service (FTS), via the Humanitarian Data Exchange (HDX); share computed by IN/UTERO", url: "https://data.humdata.org/dataset/global-requirements-and-funding-data" },
  outbreaks: { fn: outbreaks, license: "WHO website terms: non-commercial use of extracts, source cited", credit: "World Health Organization, Disease Outbreak News; only disease, place and date", url: "https://www.who.int/emergencies/disease-outbreak-news" },
  network: { fn: network, license: "CC BY-NC 4.0", credit: "Cloudflare Radar (internet outages and DDoS attack data)", url: "https://radar.cloudflare.com/" }
};

const sources = {}, events = [], dose = [], fills = {};
// prova senza scrivere: DRY=1, e ONLY=war,raids per provare solo alcune fonti
// ADD=war,raids aggiunge solo quelle fonti ai dati del giorno, senza rileggere le altre
const ADD = process.env.ADD ? process.env.ADD.split(",") : null;
const DRY = !!process.env.DRY, ONLY = DRY && process.env.ONLY ? process.env.ONLY.split(",") : null;
const prevDose = Array.isArray(prev.dose) ? prev.dose : [];
for (const [key, s] of Object.entries(SOURCES)) {
  if (ONLY && !ONLY.includes(key)) continue;
  if (ADD && !ADD.includes(key)) {
    if (prevSources[key]) sources[key] = prevSources[key];
    (prev.events || []).filter((e) => e.source === key).forEach((e) => events.push(e));
    prevDose.filter((d) => d.source === key).forEach((d) => dose.push(d));
    continue;
  }
  try {
    const res = await s.fn();
    sources[key] = { ok: true, stale: false, lastOk: now.toISOString(), license: s.license, credit: s.credit, url: s.url, metrics: res.metrics, points: res.points };
    (res.events || []).forEach((e) => events.push(e));
    (res.dose || []).forEach((d) => dose.push(d));
    Object.assign(fills, res.fill || {});
  } catch (e) {
    const old = prevSources[key] || {};
    sources[key] = { ...old, ok: false, stale: true, license: s.license, credit: s.credit, url: s.url, error: String(e.message || e) };
    prevDose.filter((d) => d.source === key).forEach((d) => dose.push({ ...d, stale: true }));
  }
}

const out = { generated: ADD ? prev.generated : now.toISOString(), gestation: ADD ? prev.gestation : gestation, sources, events, dose };
if (!DRY) writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");

// --- REGISTRO (ledger): i fatti di ogni giorno, per rifare la gestazione identica dagli stessi dati ---
// una voce per data di run (UTC); un nuovo run nello stesso giorno la sostituisce
// solo fatti compatti: la traduzione in danno e grazia la fa il front, cosi si puo affinare senza riscrivere la storia
// il front applica la voce del giorno X durante il giorno X+1: il mondo impiega un giorno ad attraversare il vetro
const okM = (k) => (sources[k] && sources[k].ok ? sources[k].metrics : null);
const ev = (k) => events.filter((e) => e.source === k);
const entry = { stale: Object.keys(sources).filter((k) => !sources[k].ok) };
const mC = okM("co2");
if (mC) entry.co2 = [mC.ppm, mC.yoyDelta, mC.abovePreindustrial, mC.ppm >= mC.record ? 1 : 0];
const mH = okM("heat");
if (mH) entry.heat = { mean: mH.meanAnomaly, hot: mH.hotShare, ev: ev("heat").map((e) => [e.place, e.value]) };
if (okM("disasters")) entry.dis = ev("disasters").map((e) => [e.eventId, e.value, (e.unit || "").split(" ")[0]]);
const mN = okM("network");
if (mN) entry.net = { gov: mN.governmentDirected || 0, ev: ev("network").map((e) => [e.eventId, e.value]) };
if (okM("ema")) entry.med = ev("ema").map((e) => [e.eventId, e.date, e.value, (e.unit || "").split(" — ")[1] || ""]);
if (okM("famine")) entry.fam = ev("famine").map((e) => [e.eventId, e.place, e.value]);
if (okM("outbreaks")) entry.don = ev("outbreaks").map((e) => [e.eventId, e.date, e.value, e.place]);
// dati annuali: anche se la fonte tace, vale l'ultima misura conosciuta
const mW = sources.world && sources.world.metrics, mA = sources.aid && sources.aid.metrics;
if (mW && mW.facts) entry.world = mW.facts;
if (mA && mA.share != null) entry.aid = [mA.year, mA.share];
entry.dose = dose.map((d) => [d.source, d.organ, d.flow, d.year, d.total, d.perDay]);
// se una fonte fallisce nel secondo giro del giorno, resta il fatto buono del primo
const dayKey = new Date(today).toISOString().slice(0, 10), before = ledger.days[dayKey] || {};
for (const [f, src] of [["co2", "co2"], ["heat", "heat"], ["dis", "disasters"], ["net", "network"], ["med", "ema"], ["fam", "famine"], ["don", "outbreaks"], ["world", "world"], ["aid", "aid"]]) {
  if (!(f in entry) && f in before) { entry[f] = before[f]; entry.stale = entry.stale.filter((k) => k !== src); }
}
for (const f of ["war", "raid", "air"]) if (f in before) entry[f] = before[f];
if (!ADD || dayKey in ledger.days) ledger.days[dayKey] = ADD ? { ...entry, ...before, stale: before.stale } : entry;
// i fatti che arrivano tardi vanno nel loro giorno; un fatto gia scritto non si tocca mai
for (const [f, days] of Object.entries(fills)) for (const [k, v] of Object.entries(days)) if (ledger.days[k] && !(f in ledger.days[k])) ledger.days[k][f] = v;
// le razioni annuali valgono dal giorno 0: i giorni della gestazione che non le hanno le ricevono
for (const [k, e] of Object.entries(ledger.days)) if (k >= ymd(START)) for (const f of ["world", "aid"]) if (!(f in e) && entry[f]) e[f] = entry[f];
if (!DRY) { mkdirSync("data", { recursive: true }); writeFileSync(LEDGER, JSON.stringify(ledger) + "\n"); }
console.log(JSON.stringify({ gestation, ...Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.ok ? v.metrics : v.error])), events: events.length, dose: dose.length }));
