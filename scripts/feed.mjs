import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";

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

// --- registro delle fonti: ognuna fallisce da sola, mai il job intero ---
const SOURCES = {
  heat: { fn: heat, license: "CC BY 4.0", credit: "Weather data by Open-Meteo.com (ERA5 baseline 1991-2020; anomalies computed by IN/UTERO)", url: "https://open-meteo.com/" },
  co2: { fn: co2, license: "CC0 1.0", credit: "Atmospheric CO2 at Mauna Loa Observatory (Maunakea Dec 2022 - Jul 2023), NOAA Global Monitoring Laboratory (Lan, Tans & Thoning) and Scripps Institution of Oceanography (Keeling)", url: "https://gml.noaa.gov/ccgg/trends/" },
  disasters: { fn: disasters, license: "CC BY 4.0", credit: "Global Disaster Alert and Coordination System, GDACS (European Union / UN OCHA)", url: "https://www.gdacs.org/" },
  migrants: { fn: migrants, license: "CC BY 4.0", credit: "IOM's Missing Migrants Project (SDG 10.7.3), processed by Our World in Data; daily ration computed by IN/UTERO", url: "https://missingmigrants.iom.int/" },
  wbl: { fn: wbl, license: "CC BY 4.0", credit: "World Bank, Women, Business and the Law (SG.LAW.INDX), processed by Our World in Data; reforms, setbacks and daily ration computed by IN/UTERO", url: "https://wbl.worldbank.org/" },
  ema: { fn: ema, license: "Reuse allowed with source acknowledged (EMA legal notice)", credit: "European Medicines Agency (EMA), medicines data; first authorisations of a substance selected by IN/UTERO", url: "https://www.ema.europa.eu/en/about-us/about-website/download-website-data-json-data-format" },
  network: { fn: network, license: "CC BY-NC 4.0", credit: "Cloudflare Radar (internet outages and DDoS attack data)", url: "https://radar.cloudflare.com/" }
};

const sources = {}, events = [], dose = [];
const prevDose = Array.isArray(prev.dose) ? prev.dose : [];
for (const [key, s] of Object.entries(SOURCES)) {
  try {
    const res = await s.fn();
    sources[key] = { ok: true, stale: false, lastOk: now.toISOString(), license: s.license, credit: s.credit, url: s.url, metrics: res.metrics, points: res.points };
    (res.events || []).forEach((e) => events.push(e));
    (res.dose || []).forEach((d) => dose.push(d));
  } catch (e) {
    const old = prevSources[key] || {};
    sources[key] = { ...old, ok: false, stale: true, license: s.license, credit: s.credit, url: s.url, error: String(e.message || e) };
    prevDose.filter((d) => d.source === key).forEach((d) => dose.push({ ...d, stale: true }));
  }
}

const out = { generated: now.toISOString(), gestation, sources, events, dose };
writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");

// --- REGISTRO (ledger): i fatti di ogni giorno, per rifare la gestazione identica dagli stessi dati ---
// una voce per data di run (UTC); un nuovo run nello stesso giorno la sostituisce
// solo fatti compatti: la traduzione in danno e grazia la fa il front, cosi si puo affinare senza riscrivere la storia
// il front applica la voce del giorno X durante il giorno X+1: il mondo impiega un giorno ad attraversare il vetro
const LEDGER = "data/ledger.json";
const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : { v: 1, day0: "2026-12-26", days: {} };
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
entry.dose = dose.map((d) => [d.source, d.organ, d.flow, d.year, d.total, d.perDay]);
// se una fonte fallisce nel secondo giro del giorno, resta il fatto buono del primo
const dayKey = new Date(today).toISOString().slice(0, 10), before = ledger.days[dayKey] || {};
for (const [f, src] of [["co2", "co2"], ["heat", "heat"], ["dis", "disasters"], ["net", "network"], ["med", "ema"]]) {
  if (!(f in entry) && f in before) { entry[f] = before[f]; entry.stale = entry.stale.filter((k) => k !== src); }
}
ledger.days[dayKey] = entry;
mkdirSync("data", { recursive: true });
writeFileSync(LEDGER, JSON.stringify(ledger) + "\n");
console.log(JSON.stringify({ gestation, ...Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.ok ? v.metrics : v.error])), events: events.length, dose: dose.length }));
