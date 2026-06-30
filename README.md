# ⚔️ Riot LoL Stats

A simple **local** web app that shows how many League of Legends games you've played and how many **hours** you've spent — using the **official Riot Games API**. It breaks everything down **by mode** (Ranked / Normal / ARAM / Co-op / Other) with games **and** hours per mode, plus win rate, KDA and most-played champions.

> **No password.** It never asks for or stores your Riot login. It uses only your **Riot ID** (`Name#TAG`) and your own free **API key**. Everything runs locally on your machine — your key never leaves your computer.

---

## ✨ Features
- **Total games** + **total hours** played
- **Per-mode breakdown** (count + hours): Ranked, Normal, ARAM, Co-op vs AI, Other modes
- Win rate, average KDA, top champions, last-matches table
- **Live progress bar** while it loads (Server-Sent Events)
- Choose how many matches to analyze: `20` → **`ALL available`**
- **Disk cache** — the slow full load happens only once; future runs read from cache and fetch only new games
- **Zero dependencies** — pure Node.js (built-in `fetch` + `http`)

## ✅ Requirements
- **Node.js 18+** (uses the global `fetch`). Check with `node --version`.
- A free **Riot API key** (see below).

---

## 1) Get a Riot API key (free, ~1 min)
1. Go to **https://developer.riotgames.com** and sign in with your Riot account.
2. On the dashboard, find **DEVELOPMENT API KEY** → click **Regenerate API Key**.
3. Copy the key — it starts with `RGAPI-...`.

> ⚠️ **Development keys expire every 24 hours.** When it stops working, just regenerate and paste the new one. For heavy/continuous use, apply for a *Personal/Production* key (higher rate limit) on the same portal.

## 2) Add your key
Create a file named **`.riot_key`** in the project root and paste **only** the key inside:

```
RGAPI-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

There's a `.riot_key.example` you can copy. (Alternatively, set an environment variable `RIOT_API_KEY=RGAPI-...`.)

## 3) Run
- **Windows:** double-click **`start.bat`** (opens the browser automatically).
- **Any OS / terminal:** `node server.js`

Then open **http://localhost:5173**, enter your `Name#TAG`, pick your **region**, choose how many matches, and click **Calculate**.

| Region option | Servers |
|---|---|
| Europe | EUW, EUNE, TR, RU |
| Americas | NA, BR, LAN, LAS |
| Asia | KR, JP |
| SEA | OCE, PH, SG, TH, TW, VN |

---

## 🔍 How it works
Three official Riot API calls:
1. **Account-V1** — `Name#TAG` → `puuid`
2. **Match-V5** — `puuid` → list of match IDs (100 per request)
3. **Match-V5** — each match ID → details (`queueId` + `gameDuration`)

The server sums games and durations per mode, then computes hours, win rate, KDA, etc. Match summaries are cached per account in `cache/<puuid>.json`, so re-runs only fetch new games.

## ⚠️ Limitations (be aware)
- **"Total hours"** = sum of match durations. It does **not** count time in the menu, lobby or champ-select. Riot does **not** expose a single "hours since account creation" number anywhere — this is the closest possible estimate.
- **History depth:** Match-V5 keeps roughly the **last ~2 years** of matches for most queues. Older matches are purged by Riot and **cannot** be retrieved by anyone. `ALL available` = everything Riot still serves.
- **Rate limit (dev key):** ~**100 requests / 2 min**. Each match = 1 request, so a big history takes a while (e.g. **~900 games ≈ ~19 min** on the first run). The server automatically waits when rate-limited — just let it run. Thanks to the cache, you only wait once.

## 🔒 Privacy
Runs entirely on your machine. Nothing is sent anywhere except to the official Riot API. Your `.riot_key` and the `cache/` folder are **git-ignored** by default — keep your key private.

---

*This project isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games and all associated properties are trademarks or registered trademarks of Riot Games, Inc.*
