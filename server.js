// Riot LoL Stats — lokalni server (Node.js, bez dodatnih biblioteka)
// Cuva API kljuc na serveru i poziva zvanicni Riot API.
// Racuna SVE (ili N) meceva, po modu (ranked / normal / aram / ostalo): broj + sati.
// Pokretanje:  node server.js   (pa otvori http://localhost:5173)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = process.env.PORT || 5173;
const ID_PAGE = 100;        // koliko match ID-jeva po pozivu (max je 100)
const ID_HARD_CAP = 10000;  // sigurnosni limit da ne ide u beskonacno
const DETAIL_CONCURRENCY = 10;

// ---------------------------------------------------------------------------
// API kljuc: prvo iz env promenljive RIOT_API_KEY, pa iz fajla .riot_key
// ---------------------------------------------------------------------------
function loadApiKey() {
  // Uzmi samo prvi "token" (kljuc nema razmake) — da slucajno upisan Riot ID
  // ili visak teksta u .riot_key ne pokvari header.
  const firstToken = (s) => (s || '').trim().split(/\s+/)[0] || '';
  if (process.env.RIOT_API_KEY && process.env.RIOT_API_KEY.trim()) {
    return firstToken(process.env.RIOT_API_KEY);
  }
  try {
    const k = firstToken(fs.readFileSync(path.join(__dirname, '.riot_key'), 'utf8'));
    if (k) return k;
  } catch (_) {}
  return null;
}

// Riot "routing" klasteri za Account-V1 i Match-V5
const CLUSTERS = {
  europe:   { account: 'europe',   match: 'europe' },
  americas: { account: 'americas', match: 'americas' },
  asia:     { account: 'asia',     match: 'asia' },
  sea:      { account: 'asia',     match: 'sea' },
};

// Imena queue-ova (queueId -> opis)
const QUEUES = {
  400: 'Normal Draft', 430: 'Normal Blind', 490: 'Quickplay', 480: 'Swiftplay',
  420: 'Ranked Solo/Duo', 440: 'Ranked Flex',
  450: 'ARAM', 100: 'ARAM (Butchers Bridge)', 720: 'ARAM Clash',
  700: 'Clash',
  830: 'Co-op vs AI (Intro)', 840: 'Co-op vs AI (Beginner)', 850: 'Co-op vs AI (Intermediate)',
  870: 'Co-op vs AI (Intro)', 880: 'Co-op vs AI (Beginner)', 890: 'Co-op vs AI (Intermediate)',
  900: 'ARURF', 1900: 'URF', 1020: 'One for All', 1700: 'Arena', 1710: 'Arena',
  1300: 'Nexus Blitz', 1400: 'Ultimate Spellbook',
};

// Grupisanje u kategorije
function categoryOf(qid) {
  if (qid === 420 || qid === 440) return 'Ranked';
  if (qid === 400 || qid === 430 || qid === 490 || qid === 480) return 'Normal';
  if (qid === 450 || qid === 100 || qid === 720) return 'ARAM';
  if ([830, 840, 850, 870, 880, 890].includes(qid)) return 'Co-op vs AI';
  return 'Ostali modovi';
}

// ---------------------------------------------------------------------------
// Kes meceva na disku. Zavrsen mec je nepromenljiv -> savrseno za kes.
// Po nalogu:  cache/<puuid>.json = { matchId: rezime, ... }
// ---------------------------------------------------------------------------
const CACHE_DIR = path.join(__dirname, 'cache');

function cacheFile(puuid) {
  return path.join(CACHE_DIR, String(puuid).replace(/[^a-zA-Z0-9_-]/g, '_') + '.json');
}
function loadCache(puuid) {
  try { return JSON.parse(fs.readFileSync(cacheFile(puuid), 'utf8')); }
  catch (_) { return {}; }
}
function saveCache(puuid, map) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(cacheFile(puuid), JSON.stringify(map));
  } catch (_) { /* kes nije kritican */ }
}

// Iz sirovog meca izvuci kompaktan rezime (sve sto treba za statistiku)
function extractMatch(m, puuid) {
  const info = m.info;
  let dur = Number(info.gameDuration) || 0;
  if (info.gameEndTimestamp == null) dur = dur / 1000; // pre patcha 11.20: u ms
  const qid = info.queueId;
  const p = (info.participants || []).find((x) => x.puuid === puuid);
  return {
    matchId: m.metadata?.matchId || null,
    queueId: qid,
    queue: QUEUES[qid] || ('Queue ' + qid),
    category: categoryOf(qid),
    durationSec: Math.round(dur),
    timestamp: info.gameStartTimestamp || info.gameCreation || null,
    champion: p ? p.championName : null,
    win: p ? !!p.win : null,
    kills: p ? (p.kills || 0) : 0,
    deaths: p ? (p.deaths || 0) : 0,
    assists: p ? (p.assists || 0) : 0,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpErr(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Poziv ka Riot API-ju, sa automatskim cekanjem na 429 (rate limit)
async function riotFetch(url, apiKey, attempt = 0) {
  let res;
  try {
    res = await fetch(url, { headers: { 'X-Riot-Token': apiKey } });
  } catch (netErr) {
    if (attempt < 4) { await sleep(1000); return riotFetch(url, apiKey, attempt + 1); }
    throw httpErr(502, 'Ne mogu da se povezem na Riot API: ' + netErr.message);
  }
  if (res.status === 429 && attempt < 8) {
    const retry = parseInt(res.headers.get('retry-after') || '2', 10);
    await sleep((retry + 0.5) * 1000);
    return riotFetch(url, apiKey, attempt + 1);
  }
  if (res.status === 401 || res.status === 403) {
    throw httpErr(res.status, 'API kljuc je nevazeci ili istekao (dev kljuc traje 24h). Osvezi ga na developer.riotgames.com.');
  }
  if (res.status === 404) {
    throw httpErr(404, 'Nije pronadjeno (proveri Riot ID i region).');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw httpErr(res.status, `Riot API ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

// Obrada vise zadataka uz ogranicenje paralelizma + progres
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let i = 0;
  async function run() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

// ---------------------------------------------------------------------------
// Glavna logika
// ---------------------------------------------------------------------------
async function computeStats({ riotId, cluster, max }, onProgress, isAborted) {
  const apiKey = loadApiKey();
  if (!apiKey) throw httpErr(500, 'Nema API kljuca. Postavi ga u fajl .riot_key ili env RIOT_API_KEY (vidi README).');

  const c = CLUSTERS[cluster] || CLUSTERS.europe;
  const hashIdx = (riotId || '').lastIndexOf('#');
  if (hashIdx < 1) throw httpErr(400, 'Riot ID mora biti u formatu Ime#TAG (npr. Faker#KR1).');
  const gameName = riotId.slice(0, hashIdx).trim();
  const tagLine = riotId.slice(hashIdx + 1).trim();

  // 1) PUUID
  onProgress({ phase: 'account', message: 'Tražim nalog…' });
  const account = await riotFetch(
    `https://${c.account}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/` +
      `${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`,
    apiKey
  );
  const puuid = account.puuid;

  // 2) Svi (ili do "max") match ID-jevi
  const cap = max && max > 0 ? max : ID_HARD_CAP;
  const ids = [];
  let start = 0;
  while (ids.length < cap) {
    if (isAborted()) return null;
    const batch = Math.min(ID_PAGE, cap - ids.length);
    const page = await riotFetch(
      `https://${c.match}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids` +
        `?start=${start}&count=${batch}`,
      apiKey
    );
    if (!page.length) break;
    ids.push(...page);
    start += page.length;
    onProgress({ phase: 'ids', idsFound: ids.length, message: `Pronadjeno ID-jeva: ${ids.length}` });
    if (page.length < batch) break;
  }

  // 3) Detalji meceva — prvo iz kesa, samo NOVI se povlace sa API-ja
  const cache = loadCache(puuid);
  const summaries = [];
  for (const id of ids) {
    if (cache[id]) summaries.push(cache[id]);
  }
  const toFetch = ids.filter((id) => !cache[id]);
  const total = ids.length;
  const fromCache = total - toFetch.length;
  let processed = fromCache;
  let dirty = false;
  onProgress({
    phase: 'details', processed, total,
    message: fromCache
      ? `Iz keša: ${fromCache} • povlačim novih: ${toFetch.length}…`
      : `Povlačim mečeve: 0/${total}…`,
  });

  await mapLimit(toFetch, DETAIL_CONCURRENCY, async (id) => {
    if (isAborted()) return;
    const m = await riotFetch(`https://${c.match}.api.riotgames.com/lol/match/v5/matches/${id}`, apiKey)
      .catch(() => null);
    processed++;
    if (m && m.info) {
      const s = extractMatch(m, puuid);
      cache[id] = s;
      dirty = true;
      summaries.push(s);
    }
    if (processed % 3 === 0 || processed === total) {
      onProgress({ phase: 'details', processed, total, message: `Obradjujem mečeve: ${processed}/${total}` });
    }
  });
  if (isAborted()) return null;
  if (dirty) saveCache(puuid, cache); // sacuvaj nove meceve u kes

  // 4) Agregacija (iz rezimea — kesiranih i novih)
  let totalSeconds = 0, wins = 0, losses = 0, kills = 0, deaths = 0, assists = 0, analyzed = 0;
  let firstTs = null, lastTs = null;
  const champCount = {};
  const queueAgg = {};     // qid -> { games, seconds }
  const catAgg = {};       // kategorija -> { games, seconds, wins, losses }
  const matchList = [];

  for (const s of summaries) {
    const dur = s.durationSec || 0;
    totalSeconds += dur;
    analyzed++;

    const ts = s.timestamp || null;
    if (ts) { firstTs = firstTs == null ? ts : Math.min(firstTs, ts); lastTs = lastTs == null ? ts : Math.max(lastTs, ts); }

    const qid = s.queueId;
    const cat = s.category || categoryOf(qid);
    (queueAgg[qid] ||= { games: 0, seconds: 0 });
    queueAgg[qid].games++; queueAgg[qid].seconds += dur;
    (catAgg[cat] ||= { games: 0, seconds: 0, wins: 0, losses: 0 });
    catAgg[cat].games++; catAgg[cat].seconds += dur;

    if (s.champion != null) {
      if (s.win) { wins++; catAgg[cat].wins++; } else { losses++; catAgg[cat].losses++; }
      kills += s.kills || 0; deaths += s.deaths || 0; assists += s.assists || 0;
      champCount[s.champion] = (champCount[s.champion] || 0) + 1;
    }

    matchList.push({
      matchId: s.matchId,
      queue: s.queue || (QUEUES[qid] || ('Queue ' + qid)),
      category: cat,
      durationSec: dur,
      timestamp: ts, champion: s.champion, win: s.win,
      kills: s.kills || 0, deaths: s.deaths || 0, assists: s.assists || 0,
    });
  }

  matchList.sort((x, y) => (y.timestamp || 0) - (x.timestamp || 0));

  const topChamps = Object.entries(champCount)
    .map(([name, games]) => ({ name, games }))
    .sort((a, b) => b.games - a.games).slice(0, 12);

  const CAT_ORDER = ['Ranked', 'Normal', 'ARAM', 'Co-op vs AI', 'Ostali modovi'];
  const byCategory = Object.entries(catAgg)
    .map(([name, v]) => ({
      name, games: v.games, seconds: Math.round(v.seconds),
      hours: +(v.seconds / 3600).toFixed(1), wins: v.wins, losses: v.losses,
      winrate: (v.wins + v.losses) ? +((v.wins / (v.wins + v.losses)) * 100).toFixed(1) : null,
    }))
    .sort((a, b) => (CAT_ORDER.indexOf(a.name) - CAT_ORDER.indexOf(b.name)));

  const byQueue = Object.entries(queueAgg)
    .map(([qid, v]) => ({
      queue: QUEUES[qid] || ('Queue ' + qid), category: categoryOf(+qid),
      games: v.games, seconds: Math.round(v.seconds), hours: +(v.seconds / 3600).toFixed(1),
    }))
    .sort((a, b) => b.seconds - a.seconds);

  return {
    account: { gameName: account.gameName || gameName, tagLine: account.tagLine || tagLine, puuid },
    matchIdsFound: ids.length, analyzed, fromCache, fetchedNew: toFetch.length,
    totalSeconds: Math.round(totalSeconds), totalHours: +(totalSeconds / 3600).toFixed(1),
    avgMinutes: analyzed ? +((totalSeconds / 60) / analyzed).toFixed(1) : 0,
    wins, losses, winrate: (wins + losses) ? +((wins / (wins + losses)) * 100).toFixed(1) : null,
    kills, deaths, assists, kda: deaths ? +(((kills + assists) / deaths)).toFixed(2) : (kills + assists),
    firstTs, lastTs, topChamps, byCategory, byQueue, matches: matchList,
  };
}

// ---------------------------------------------------------------------------
// HTTP server (SSE za /api/stats)
// ---------------------------------------------------------------------------
function serveStatic(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/' || url.pathname === '/index.html') {
    return serveStatic(res, path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8');
  }

  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, hasKey: !!loadApiKey() }));
    return;
  }

  if (url.pathname === '/api/stats') {
    // Server-Sent Events
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    let aborted = false;
    req.on('close', () => { aborted = true; });
    const send = (event, data) => {
      if (aborted) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const riotId = url.searchParams.get('riotId') || '';
      const cluster = url.searchParams.get('region') || 'europe';
      const countParam = url.searchParams.get('count') || '50';
      let max = countParam === 'all' ? 0 : parseInt(countParam, 10);
      if (countParam !== 'all' && (!Number.isFinite(max) || max < 1)) max = 50;

      const data = await computeStats(
        { riotId, cluster, max },
        (p) => send('progress', p),
        () => aborted
      );
      if (!aborted && data) send('done', data);
    } catch (err) {
      send('error', { error: err.message || 'Greska', status: err.status || 500 });
    } finally {
      if (!aborted) res.end();
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`\n  Riot LoL Stats radi na:  http://localhost:${PORT}\n`);
  if (!loadApiKey()) {
    console.log('  UPOZORENJE: nema API kljuca. Napravi fajl ".riot_key" sa kljucem (vidi README).\n');
  }
});
