
  export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (url.pathname === "/api/upcoming") {
      if (!env.API_KEY) {
        return new Response(JSON.stringify({ matches: [], err: "No API_KEY" }), {
          headers: { "Content-Type": "application/json" }
        });
      }

      try {
        // Dhaka (+06:00) date for today's fixtures
        const now = new Date();
        const dhakaNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
        const dateStr = dhakaNow.toISOString().slice(0, 10);

        const r = await fetch(`https://v3.football.api-sports.io/fixtures?date=${dateStr}&timezone=Asia/Dhaka`, {
          headers: { "x-apisports-key": env.API_KEY },
          cf: { cacheTtl: 120, cacheEverything: true }
        });
        const d = await r.json();
        const currentEpoch = Math.floor(Date.now() / 1000);

        const allToday = (d.response || [])
          .filter(f => {
            const ts = Number(f.fixture?.timestamp || 0);
            const shortSt = f.fixture?.status?.short || "";
            return ts > currentEpoch && ["NS", "TBD"].includes(shortSt);
          })
          .map(f => {
            const ts = Number(f.fixture?.timestamp || 0);
            const minsAway = Math.max(0, Math.round((ts - currentEpoch) / 60));
            return {
              id: f.fixture?.id,
              league: f.league?.name || "League",
              country: f.league?.country || "",
              home: f.teams?.home?.name || "",
              away: f.teams?.away?.name || "",
              kickoff: f.fixture?.date || "",
              minsAway,
              ts
            };
          })
          .sort((a, b) => a.ts - b.ts);

        const withinOneHour = allToday.filter(m => m.minsAway <= 65);
        const matches = withinOneHour.length ? withinOneHour : allToday.slice(0, 12);

        return new Response(JSON.stringify({
          matches,
          exactOneHourCount: withinOneHour.length,
          date: dateStr
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ matches: [], err: "Fetch failed" }), {
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Match Analyzer & Multi Builder</title><style>
body{margin:0;background:#0d1117;color:#e6edf3;font-family:sans-serif;padding:14px}
h2{margin:0 0 10px 0;font-size:18px;color:#58a6ff}
.top{display:flex;gap:8px;margin-bottom:12px}
input,button{padding:10px;border-radius:8px;border:1px solid #30363d;background:#161b22;color:#fff}
input{flex:1}
button{background:#238636;border:0;font-weight:700;cursor:pointer}
.multi-box{background:#161b22;border:1px solid #2ea043;border-radius:10px;padding:12px;margin-bottom:14px}
.multi-title{font-weight:700;color:#3fb950;font-size:14px;margin-bottom:8px}
.multi-item{padding:8px 0;border-top:1px solid #21262d;font-size:13px}
.multi-item:first-of-type{border-top:0;padding-top:0}
.note{font-size:11px;color:#8b949e;margin-top:8px}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:12px;margin-bottom:10px}
.meta{font-size:12px;color:#8b949e;display:flex;justify-content:space-between;margin-bottom:6px;gap:8px}
.badge{background:#1f242c;color:#79c0ff;padding:2px 8px;border-radius:999px;font-size:11px;white-space:nowrap}
.teams{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:15px;gap:8px}
.vs{color:#8b949e;font-size:12px}
.analysis{margin-top:8px;background:#0d1117;border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.45}
.pred{color:#58a6ff;font-weight:700}
.reason{color:#8b949e;margin-top:3px}
.empty{text-align:center;color:#8b949e;padding:24px 10px}
</style></head><body>
<h2>Pre-Match Analyzer & Multi Builder</h2>
<div class="top">
  <input id="q" placeholder="Search team or league...">
  <button onclick="load()">Refresh</button>
</div>
<div class="multi-box">
  <div class="multi-title">Auto Multi Accumulator (Top 3 Picks)</div>
  <div id="multi" class="empty">Loading picks...</div>
  <div class="note">For informational/analytical support only. Football carries risk; no prediction or multi is guaranteed.</div>
</div>
<div id="statusNote" class="note" style="margin-bottom:10px"></div>
<div id="list" class="empty">Loading upcoming matches...</div>
<script>
let all = [];
let exactCount = 0;

function analyzeMatch(m) {
  let score = 55;
  let pred = "Home / Draw Double Chance";
  let reason = "Balanced pre-match setup; monitor starting XI 60 mins before kickoff.";

  const l = (m.league || "").toLowerCase();
  if (l.includes("cup") || l.includes("u17") || l.includes("u19") || l.includes("u21") || l.includes("friendly")) {
    score -= 8;
    pred = "Over 1.5 Goals / Open Trend";
    reason = "Youth, cup, or friendly fixtures often see rotation and open spaces.";
  } else if (l.includes("premier") || l.includes("bundesliga") || l.includes("serie a") || l.includes("la liga") || l.includes("ligue 1") || l.includes("pro league")) {
    score += 7;
    pred = "Home Edge / Goal Trend";
    reason = "Established league structure; home side advantage and tempo are key factors.";
