
      export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    // কমা দিয়ে আলাদা করা সব API Key লোড করা হচ্ছে
    const API_KEYS = (env.API_KEY || "")
      .split(",")
      .map(k => k.trim())
      .filter(Boolean);

    // অটো-সুইচিং ও স্মার্ট ক্যাশিং সহ API কল ফাংশন
    async function apiCall(endpoint, cacheSeconds = 300) {
      if (!API_KEYS.length) return { data: null, error: "No API_KEY configured" };

      for (let i = 0; i < API_KEYS.length; i++) {
        const currentKey = API_KEYS[i];
        try {
          const r = await fetch(`https://api-sports.io${endpoint}`, {
            headers: { "x-apisports-key": currentKey },
            cf: { cacheTtl: cacheSeconds, cacheEverything: true }
          });

          if (!r.ok) continue; // HTTP এরর হলে পরের Key ট্রাই করবে

          const jsonRes = await r.json();

          // API-Sports লিমিট শেষ হলে বা ইনভ্যালিড Key হলে errors অবজেক্ট পাঠায়
          if (jsonRes.errors && Object.keys(jsonRes.errors).length > 0) {
            const errMsg = JSON.stringify(jsonRes.errors).toLowerCase();
            if (errMsg.includes("limit") || errMsg.includes("requests") || errMsg.includes("token")) {
              continue; // লিমিট শেষ! অটোমেটিক পরের Key-তে সুইচ করবে
            }
          }

          // হেডার থেকে অবশিষ্ট লিমিট বের করা
          const remaining = r.headers.get("x-ratelimit-requests-remaining");

          return {
            data: jsonRes,
            activeKeyIndex: i + 1,
            totalKeys: API_KEYS.length,
            remaining: remaining !== null ? Number(remaining) : null
          };
        } catch (e) {
          continue; // নেটওয়ার্ক এরর হলে পরের Key ট্রাই করবে
        }
      }

      return { data: null, error: "সবগুলো API Key-এর দৈনিক লিমিট শেষ হয়ে গেছে!" };
    }

    function json(data, status = 200) {
      return new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" }
      });
    }

    // ===================== 1. UPCOMING MATCHES =====================
    if (url.pathname === "/api/upcoming") {
      if (!API_KEYS.length) return json({ matches: [], err: "Cloudflare-এ API_KEY সেট করা নেই" });

      try {
        const now = new Date();
        const dhakaNow = new Date(now.getTime() + 6 * 3600 * 1000);
        const todayStr = dhakaNow.toISOString().slice(0, 10);

        const tomorrow = new Date(dhakaNow.getTime() + 24 * 3600 * 1000);
        const tomorrowStr = tomorrow.toISOString().slice(0, 10);

        const currentEpoch = Math.floor(Date.now() / 1000);
        const next24HoursEpoch = currentEpoch + 24 * 3600;

        const [todayRes, tomorrowRes] = await Promise.all([
          apiCall(`/fixtures?date=${todayStr}&timezone=Asia/Dhaka`, 600),
          apiCall(`/fixtures?date=${tomorrowStr}&timezone=Asia/Dhaka`, 1800)
        ]);

        if (!todayRes.data && !tomorrowRes.data) {
          return json({ matches: [], err: todayRes.error || "API Limit শেষ" });
        }

        const combined = [
          ...(todayRes.data?.response || []),
          ...(tomorrowRes.data?.response || [])
        ];

        const matches = combined
          .filter(f => {
            const ts = Number(f.fixture?.timestamp || 0);
            const st = f.fixture?.status?.short || "";
            return ts > currentEpoch && ts <= next24HoursEpoch && ["NS", "TBD"].includes(st);
          })
          .map(f => {
            const ts = Number(f.fixture?.timestamp || 0);
            return {
              id: f.fixture.id,
              league: f.league?.name || "League",
              country: f.league?.country || "",
              home: f.teams?.home?.name || "",
              away: f.teams?.away?.name || "",
              homeLogo: f.teams?.home?.logo || "",
              awayLogo: f.teams?.away?.logo || "",
              homeId: f.teams?.home?.id,
              awayId: f.teams?.away?.id,
              kickoff: f.fixture?.date || "",
              minsAway: Math.max(0, Math.round((ts - currentEpoch) / 60)),
              ts
            };
          })
          .sort((a, b) => a.ts - b.ts)
          .slice(0, 25);

        return json({
          matches,
          apiStatus: {
            activeKey: todayRes.activeKeyIndex || tomorrowRes.activeKeyIndex,
            totalKeys: API_KEYS.length,
            remaining: todayRes.remaining ?? tomorrowRes.remaining
          }
        });
      } catch (e) {
        return json({ matches: [], err: "ডেটা আনতে সমস্যা হয়েছে" });
      }
    }

    // ===================== 2. DEEP REALISTIC ANALYSIS =====================
    if (url.pathname === "/api/analyze") {
      if (!API_KEYS.length) return json({ err: "No API_KEY" }, 400);

      const fixtureId = url.searchParams.get("id");
      const homeId = Number(url.searchParams.get("homeId"));
      const awayId = Number(url.searchParams.get("awayId"));

      if (!fixtureId || !homeId || !awayId) return json({ err: "Invalid params" }, 400);

      try {
        const [homeRes, awayRes, h2hRes, injuryRes, lineupRes] = await Promise.all([
          apiCall(`/fixtures?team=${homeId}&last=10`, 1800),
          apiCall(`/fixtures?team=${awayId}&last=10`, 1800),
          apiCall(`/fixtures/headtohead?h2h=${homeId}-${awayId}&last=6`, 3600),
          apiCall(`/injuries?fixture=${fixtureId}`, 1800),
          apiCall(`/fixtures/lineups?fixture=${fixtureId}`, 900)
        ]);

        if (!homeRes.data && !awayRes.data) {
          return json({ err: homeRes.error || "সবগুলো API Key-এর লিমিট শেষ!" }, 429);
        }

        function analyzeTeam(fixtures, teamId, isHomeTeam) {
          const valid = (fixtures?.response || []).filter(f => f.fixture.status.short === "FT");
          if (!valid.length) return { form: "N/A", attack: 1.2, defense: 1.2, ppg: "1.00" };

          let pts = 0, gfTotal = 0, gaTotal = 0, venueGf = 0, venueGa = 0, venueGames = 0;
          let formArr = [];

          valid.forEach((f, idx) => {
            const playedHome = f.teams.home.id === teamId;
            const gf = playedHome ? (f.goals.home ?? 0) : (f.goals.away ?? 0);
            const ga = playedHome ? (f.goals.away ?? 0) : (f.goals.home ?? 0);

            gfTotal += gf;
            gaTotal += ga;

            if (idx < 5) {
              if (gf > ga) formArr.push("W");
              else if (gf < ga) formArr.push("L");
              else formArr.push("D");
            }

            if (gf > ga) pts += 3;
            else if (gf === ga) pts += 1;

            if (playedHome === isHomeTeam) {
              venueGames++;
              venueGf += gf;
              venueGa += ga;
            }
          });

          const avgGf = gfTotal / valid.length;
          const avgGa = gaTotal / valid.length;
          const vGf = venueGames > 0 ? venueGf / venueGames : avgGf;
          const vGa = venueGames > 0 ? venueGa / venueGames : avgGa;

          return {
            form: formArr.reverse().join(""),
            ppg: (pts / valid.length).toFixed(2),
            attack: (vGf * 0.6) + (avgGf * 0.4),
            defense: (vGa * 0.6) + (avgGa * 0.4)
          };
        }

        const homeStats = analyzeTeam(homeRes.data, homeId, true);
        const awayStats = analyzeTeam(awayRes.data, awayId, false);

        let h2hHomeWins = 0, h2hAwayWins = 0, h2hDraws = 0;
        const h2hList = h2hRes.data?.response || [];
        h2hList.forEach(f => {
          const hg = f.goals.home ?? 0;
          const ag = f.goals.away ?? 0;
          if (f.teams.home.id === homeId) {
            if (hg > ag) h2hHomeWins++;
            else if (hg < ag) h2hAwayWins++;
            else h2hDraws++;
          } else {
            if (ag > hg) h2hHomeWins++;
            else if (ag < hg) h2hAwayWins++;
            else h2hDraws++;
          }
        });

        const homeInjuries = (injuryRes.data?.response || [])
          .filter(i => i.team.id === homeId)
          .map(i => i.player?.name).filter(Boolean).slice(0, 4);
        const awayInjuries = (injuryRes.data?.response || [])
          .filter(i => i.team.id === awayId)
          .map(i => i.player?.name).filter(Boolean).slice(0, 4);

        const homePenalty = Math.max(0.85, 1 - (homeInjuries.length * 0.03));
        const awayPenalty = Math.max(0.85, 1 - (awayInjuries.length * 0.03));

        let expHomeGoals = ((homeStats.attack + awayStats.defense) / 2) * 1.12 * homePenalty;
        let expAwayGoals = ((awayStats.attack + homeStats.defense) / 2) * 0.92 * awayPenalty;

        if (h2hList.length >= 3) {
          expHomeGoals += (h2hHomeWins - h2hAwayWins) * 0.05;
          expAwayGoals += (h2hAwayWins - h2hHomeWins) * 0.05;
        }

        expHomeGoals = Math.max(0.2, Math.min(4.0, expHomeGoals));
        expAwayGoals = Math.max(0.2, Math.min(4.0, expAwayGoals));

        function poisson(k, lambda) {
          let fact = 1;
          for (let i = 2; i <= k; i++) fact *= i;
          return (Math.pow(lambda, k) * Math.exp(-lambda)) / fact;
        }

        let homeWinProb = 0, drawProb = 0, awayWinProb = 0, over25Prob = 0, bttsProb = 0;

        for (let h = 0; h <= 6; h++) {
          for (let a = 0; a <= 6; a++) {
            const p = poisson(h, expHomeGoals) * poisson(a, expAwayGoals);
            if (h > a) homeWinProb += p;
            else if (h === a) drawProb += p;
            else awayWinProb += p;

            if (h + a > 2.5) over25Prob += p;
            if (h > 0 && a > 0) bttsProb += p;
          }
        }

        const totalProb = homeWinProb + drawProb + awayWinProb || 1;
        const hPct = Math.round((homeWinProb / totalProb) * 100);
        const dPct = Math.round((drawProb / totalProb) * 100);
        const aPct = Math.max(0, 100 - hPct - dPct);

        return json({
          prediction: {
            homeWin: hPct,
            draw: dPct,
            awayWin: aPct,
            expHomeGoals: expHomeGoals.toFixed(2),
            expAwayGoals: expAwayGoals.toFixed(2),
            over25: Math.min(95, Math.round(over25Prob * 100)),
            btts: Math.min(95, Math.round(bttsProb * 100))
          },
          homeStats,
          awayStats,
          h2h: { homeWins: h2hHomeWins, awayWins: h2hAwayWins, draws: h2hDraws, total: h2hList.length },
          injuries: { home: homeInjuries, away: awayInjuries },
          lineupReady: (lineupRes.data?.response?.length || 0) >= 2,
          apiStatus: {
            activeKey: homeRes.activeKeyIndex,
            totalKeys: API_KEYS.length,
            remaining: homeRes.remaining
          }
        });

      } catch (e) {
        return json({ err: "Analysis failed" }, 500);
      }
    }

    // ===================== 3. LIVE MATCHES =====================
    if (url.pathname === "/api/live") {
      if (!API_KEYS.length) return json({ matches: [] });
      try {
        const res = await apiCall(`/fixtures?live=all`, 60);
        const lives = (res.data?.response || []).slice(0, 20).map(f => ({
          id: f.fixture.id,
          league: f.league?.name || "",
          home: f.teams?.home?.name || "",
          away: f.teams?.away?.name || "",
          homeGoals: f.goals?.home ?? 0,
          awayGoals: f.goals?.away ?? 0,
          elapsed: f.fixture?.status?.elapsed || 0
        }));
        return json({
          matches: lives,
          err: res.error,
          apiStatus: {
            activeKey: res.activeKeyIndex,
            totalKeys: API_KEYS.length,
            remaining: res.remaining
          }
        });
      } catch (e) {
        return json({ matches: [], err: "Live failed" });
      }
    }

    // ===================== 4. MODERN DARK UI =====================
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Pro AI Match Analyzer</title>
  <style>
    :root {
      --bg: #0b0f19; --card: #131b2e; --border: #232f4b;
      --text: #f1f5f9; --muted: #94a3b8; --accent: #3b82f6;
      --win: #10b981; --draw: #f59e0b; --loss: #ef4444;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 14px; max-width: 720px; margin: auto; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 10px 0 18px; border-bottom: 1px solid var(--border); margin-bottom: 16px; gap: 8px; flex-wrap: wrap; }
    h1 { font-size: 1.2rem; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .badge { background: rgba(16,185,129,0.15); color: #34d399; font-size: 0.72rem; padding: 4px 10px; border-radius: 99px; border: 1px solid rgba(16,185,129,0.3); font-weight: 600; }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tab { flex: 1; padding: 10px; background: var(--card); border: 1px solid var(--border); color: var(--muted); border-radius: 8px; font-weight: 600; cursor: pointer; text-align: center; transition: 0.2s; }
    .tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px; margin-bottom: 12px; }
    .league { font-size: 0.75rem; color: var(--muted); display: flex; justify-content: space-between; margin-bottom: 10px; }
    .teams { display: flex; justify-content: space-between; align-items: center; font-weight: 600; font-size: 0.95rem; gap: 10px; }
    .team { flex: 1; display: flex; align-items: center; gap: 8px; }
    .team.away { justify-content: flex-end; text-align: right; }
    .team img { width: 22px; height: 22px; object-fit: contain; }
    .vs { font-size: 0.75rem; color: var(--muted); background: #1e293b; padding: 4px 8px; border-radius: 6px; }
    .btn { width: 100%; margin-top: 12px; padding: 9px; background: #1e293b; border: 1px solid #334155; color: #e2e8f0; border-radius: 8px; font-weight: 600; cursor: pointer; font-size: 0.85rem; }
    .btn:hover { background: #283548; }
    .analysis { margin-top: 14px; padding-top: 14px; border-top: 1px dashed var(--border); font-size: 0.85rem; }
    .prob-bar { display: flex; height: 10px; border-radius: 99px; overflow: hidden; margin: 8px 0; background: #1e293b; }
    .p-home { background: var(--win); }
    .p-draw { background: var(--draw); }
    .p-away { background: var(--accent); }
    .prob-labels { display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; margin-bottom: 12px; }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
    .stat-box { background: #0f1626; padding: 8px 10px; border-radius: 8px; border: 1px solid #1e293b; }
    .stat-title { font-size: 0.7rem; color: var(--muted); margin-bottom: 3px; }
    .stat-val { font-weight: 700; font-size: 0.9rem; }
    .form-pill { display: inline-block; width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 4px; font-size: 0.7rem; font-weight: 700; margin-right: 2px; color: #fff; }
    .W { background: var(--win); } .D { background: var(--draw); } .L { background: var(--loss); }
    .injury-box { margin-top: 8px; font-size: 0.76rem; color: #fca5a5; background: rgba(239,68,68,0.1); padding: 7px 10px; border-radius: 6px; }
    .loader { text-align: center; padding: 30px; color: var(--muted); }
    .err-box { text-align: center; padding: 20px; color: #fca5a5; background: rgba(239,68,68,0.1); border: 1px solid rgba(239,68,68,0.3); border-radius: 10px; }
  </style>
</head>
<body>
  <header>
    <h1>⚽ AI Match Analyzer</h1>
    <span class="badge" id="api-badge">Checking Keys...</span>
  </header>

  <div class="tabs">
    <div class="tab active" id="tab-up" onclick="switchTab('upcoming')">Upcoming (24h)</div>
    <div class="tab" id="tab-live" onclick="switchTab('live')">Live Matches</div>
  </div>

  <div id="content"><div class="loader">ম্যাচ লোড হচ্ছে...</div></div>

  <script>
    function updateBadge(status) {
      const badge = document.getElementById('api-badge');
      if (!status || !status.activeKey) return;
      const remText = status.remaining !== null ? \` | Left: \${status.remaining}\` : '';
      badge.innerText = \`Key #\${status.activeKey}/\${status.totalKeys}\${remText}\`;
    }

    function formatTime(iso, minsAway) {
      const d = new Date(iso);
      const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (minsAway < 60) return \`\${time} (আর \${minsAway} মি.)\`;
      const hrs = Math.floor(minsAway / 60);
      return \`\${time} (\${hrs} ঘণ্টা পর)\`;
    }

    function renderForm(str) {
      if (!str || str === "N/A") return "N/A";
      return str.split('').map(c => \`<span class="form-pill \${c}">\${c}</span>\`).join('');
    }

    async function loadUpcoming() {
      const box = document.getElementById('content');
      box.innerHTML = '<div class="loader">আসন্ন ম্যাচ খোঁজা হচ্ছে...</div>';
      const res = await fetch('/api/upcoming');
      const data = await res.json();

      if (data.apiStatus) updateBadge(data.apiStatus);

      if (data.err && !data.matches?.length) {
        box.innerHTML = \`<div class="err-box">⚠️ \${data.err}</div>\`;
        return;
      }

      if (!data.matches?.length) {
        box.innerHTML = '<div class="loader">আগামী ২৪ ঘণ্টায় কোনো ম্যাচ পাওয়া যায়নি।</div>';
        return;
      }

      box.innerHTML = data.matches.map(m => \`
        <div class="card" id="match-\${m.id}">
          <div class="league">
            <span>\${m.country} • \${m.league}</span>
            <span style="color:#60a5fa;font-weight:600">\${formatTime(m.kickoff, m.minsAway)}</span>
          </div>
          <div class="teams">
            <div class="team">
              \${m.homeLogo ? \`<img src="\${m.homeLogo}">\` : ''}
              <span>\${m.home}</span>
            </div>
            <div class="vs">VS</div>
            <div class="team away">
              <span>\${m.away}</span>
              \${m.awayLogo ? \`<img src="\${m.awayLogo}">\` : ''}
            </div>
          </div>
          <button class="btn" id="btn-\${m.id}" onclick="analyzeMatch(\${m.id}, \${m.homeId}, \${m.awayId})">
            📊 Deep AI Analysis দেখুন
          </button>
          <div id="res-\${m.id}"></div>
        </div>
      \`).join('');
    }

    async function analyzeMatch(id, homeId, awayId) {
      const btn = document.getElementById(\`btn-\${id}\`);
      const resBox = document.getElementById(\`res-\${id}\`);
      btn.disabled = true;
      btn.innerText = "বিশ্লেষণ করা হচ্ছে...";

      const r = await fetch(\`/api/analyze?id=\${id}&homeId=\${homeId}&awayId=\${awayId}\`);
      const d = await r.json();

      if (d.apiStatus) updateBadge(d.apiStatus);

      if (d.err) {
        btn.innerText = "⚠️ " + d.err;
        return;
      }

      btn.style.display = "none";
      const p = d.prediction;

      resBox.innerHTML = \`
        <div class="analysis">
          <div class="prob-labels">
            <span style="color:#10b981">Home: \${p.homeWin}%</span>
            <span style="color:#f59e0b">Draw: \${p.draw}%</span>
            <span style="color:#60a5fa">Away: \${p.awayWin}%</span>
          </div>
          <div class="prob-bar">
            <div class="p-home" style="width:\${p.homeWin}%"></div>
            <div class="p-draw" style="width:\${p.draw}%"></div>
            <div class="p-away" style="width:\${p.awayWin}%"></div>
          </div>

          <div class="grid-2">
            <div class="stat-box">
              <div class="stat-title">Expected Goals (xG)</div>
              <div class="stat-val">\${p.expHomeGoals} - \${p.expAwayGoals}</div>
            </div>
            <div class="stat-box">
              <div class="stat-title">Goal Market Prob.</div>
              <div class="stat-val">O2.5: \${p.over25}% | BTTS: \${p.btts}%</div>
            </div>
              
