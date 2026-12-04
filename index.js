export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const API_KEYS = (env.API_KEY || "").split(",").map(k => k.trim()).filter(Boolean);

    async function apiCall(endpoint, cacheSeconds = 300) {
      if (!API_KEYS.length) return { data: null, error: "No API_KEY configured" };
      for (let i = 0; i < API_KEYS.length; i++) {
        try {
          const r = await fetch(`https://api-sports.io${endpoint}`, {
            headers: { "x-apisports-key": API_KEYS[i] },
            cf: { cacheTtl: cacheSeconds, cacheEverything: true }
          });
          if (!r.ok) continue;
          const jsonRes = await r.json();
          if (jsonRes.errors && Object.keys(jsonRes.errors).length > 0) {
            const errStr = JSON.stringify(jsonRes.errors).toLowerCase();
            if (errStr.includes("limit") || errStr.includes("requests") || errStr.includes("token")) continue;
          }
          const rem = r.headers.get("x-ratelimit-requests-remaining");
          return { data: jsonRes, activeKey: i + 1, totalKeys: API_KEYS.length, remaining: rem !== null ? Number(rem) : null };
        } catch (e) { continue; }
      }
      return { data: null, error: "All API Keys daily limit reached!" };
    }

    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

    if (url.pathname === "/api/upcoming") {
      if (!API_KEYS.length) return json({ matches: [], err: "Settings-এ গিয়ে API_KEY সেট করুন" });
      const now = new Date();
      const dhaka = new Date(now.getTime() + 6 * 3600 * 1000);
      const todayStr = dhaka.toISOString().slice(0, 10);
      const tomorrowStr = new Date(dhaka.getTime() + 86400000).toISOString().slice(0, 10);
      const curEpoch = Math.floor(Date.now() / 1000);

      const [t1, t2] = await Promise.all([
        apiCall(`/fixtures?date=${todayStr}&timezone=Asia/Dhaka`, 600),
        apiCall(`/fixtures?date=${tomorrowStr}&timezone=Asia/Dhaka`, 1800)
      ]);

      if (!t1.data && !t2.data) return json({ matches: [], err: t1.error || "API Limit End" });

      const matches = [...(t1.data?.response || []), ...(t2.data?.response || [])]
        .filter(f => {
          const ts = Number(f.fixture?.timestamp || 0);
          return ts > curEpoch && ts <= curEpoch + 86400 && ["NS", "TBD"].includes(f.fixture?.status?.short);
        })
        .map(f => ({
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
          minsAway: Math.max(0, Math.round((Number(f.fixture.timestamp) - curEpoch) / 60)),
          ts: Number(f.fixture.timestamp)
        }))
        .sort((a, b) => a.ts - b.ts)
        .slice(0, 25);

      return json({ matches, apiStatus: { activeKey: t1.activeKey || t2.activeKey, totalKeys: API_KEYS.length, remaining: t1.remaining ?? t2.remaining } });
    }

    if (url.pathname === "/api/analyze") {
      const id = url.searchParams.get("id");
      const homeId = Number(url.searchParams.get("homeId"));
      const awayId = Number(url.searchParams.get("awayId"));
      if (!id || !homeId || !awayId) return json({ err: "Invalid params" }, 400);

      const [hRes, aRes, h2hRes, injRes, lineRes] = await Promise.all([
        apiCall(`/fixtures?team=${homeId}&last=10`, 1800),
        apiCall(`/fixtures?team=${awayId}&last=10`, 1800),
        apiCall(`/fixtures/headtohead?h2h=${homeId}-${awayId}&last=6`, 3600),
        apiCall(`/injuries?fixture=${id}`, 1800),
        apiCall(`/fixtures/lineups?fixture=${id}`, 900)
      ]);

      if (!hRes.data && !aRes.data) return json({ err: hRes.error || "API Limit End" }, 429);

      function calcTeam(fixtures, teamId, isHome) {
        const valid = (fixtures?.response || []).filter(f => f.fixture.status.short === "FT");
        if (!valid.length) return { form: "N/A", attack: 1.2, defense: 1.2, ppg: "1.00" };
        let pts = 0, gf = 0, ga = 0, vGf = 0, vGa = 0, vG = 0, form = [];
        valid.forEach((f, idx) => {
          const ph = f.teams.home.id === teamId;
          const g1 = ph ? (f.goals.home ?? 0) : (f.goals.away ?? 0);
          const g2 = ph ? (f.goals.away ?? 0) : (f.goals.home ?? 0);
          gf += g1; ga += g2;
          if (idx < 5) form.push(g1 > g2 ? "W" : g1 < g2 ? "L" : "D");
          if (g1 > g2) pts += 3; else if (g1 === g2) pts += 1;
          if (ph === isHome) { vG++; vGf += g1; vGa += g2; }
        });
        const avgGf = gf / valid.length, avgGa = ga / valid.length;
        return {
          form: form.reverse().join(""),
          ppg: (pts / valid.length).toFixed(2),
          attack: ((vG ? vGf / vG : avgGf) * 0.6) + (avgGf * 0.4),
          defense: ((vG ? vGa / vG : avgGa) * 0.6) + (avgGa * 0.4)
        };
      }

      const hStats = calcTeam(hRes.data, homeId, true);
      const aStats = calcTeam(aRes.data, awayId, false);

      let hw = 0, aw = 0, dr = 0;
      const h2hList = h2hRes.data?.response || [];
      h2hList.forEach(f => {
        const hg = f.goals.home ?? 0, ag = f.goals.away ?? 0;
        if (f.teams.home.id === homeId) { hg > ag ? hw++ : hg < ag ? aw++ : dr++; }
        else { ag > hg ? hw++ : ag < hg ? aw++ : dr++; }
      });

      const hInj = (injRes.data?.response || []).filter(i => i.team.id === homeId).map(i => i.player?.name).filter(Boolean).slice(0, 4);
      const aInj = (injRes.data?.response || []).filter(i => i.team.id === awayId).map(i => i.player?.name).filter(Boolean).slice(0, 4);

      let expH = ((hStats.attack + aStats.defense) / 2) * 1.12 * Math.max(0.85, 1 - hInj.length * 0.03);
      let expA = ((aStats.attack + hStats.defense) / 2) * 0.92 * Math.max(0.85, 1 - aInj.length * 0.03);
      if (h2hList.length >= 3) { expH += (hw - aw) * 0.05; expA += (aw - hw) * 0.05; }
      expH = Math.max(0.2, Math.min(4.0, expH));
      expA = Math.max(0.2, Math.min(4.0, expA));

      const poisson = (k, l) => { let f = 1; for (let i = 2; i <= k; i++) f *= i; return (Math.pow(l, k) * Math.exp(-l)) / f; };
      let pH = 0, pD = 0, pA = 0, o25 = 0, btts = 0;
      for (let h = 0; h <= 6; h++) {
        for (let a = 0; a <= 6; a++) {
          const p = poisson(h, expH) * poisson(a, expA);
          if (h > a) pH += p; else if (h === a) pD += p; else pA += p;
          if (h + a > 2.5) o25 += p;
          if (h > 0 && a > 0) btts += p;
        }
      }
      const tot = pH + pD + pA || 1;
      const hPct = Math.round((pH / tot) * 100), dPct = Math.round((pD / tot) * 100);

      return json({
        prediction: { homeWin: hPct, draw: dPct, awayWin: Math.max(0, 100 - hPct - dPct), expHomeGoals: expH.toFixed(2), expAwayGoals: expA.toFixed(2), over25: Math.min(95, Math.round(o25 * 100)), btts: Math.min(95, Math.round(btts * 100)) },
        homeStats: hStats, awayStats: aStats,
        h2h: { homeWins: hw, awayWins: aw, draws: dr, total: h2hList.length },
        injuries: { home: hInj, away: aInj },
        lineupReady: (lineRes.data?.response?.length || 0) >= 2,
        apiStatus: { activeKey: hRes.activeKey, totalKeys: API_KEYS.length, remaining: hRes.remaining }
      });
    }

    if (url.pathname === "/api/live") {
      const res = await apiCall(`/fixtures?live=all`, 60);
      const lives = (res.data?.response || []).slice(0, 20).map(f => ({
        id: f.fixture.id, league: f.league?.name || "", home: f.teams?.home?.name || "", away: f.teams?.away?.name || "", homeGoals: f.goals?.home ?? 0, awayGoals: f.goals?.away ?? 0, elapsed: f.fixture?.status?.elapsed || 0
      }));
      return json({ matches: lives, err: res.error, apiStatus: { activeKey: res.activeKey, totalKeys: API_KEYS.length, remaining: res.remaining } });
    }

    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pro AI Match Analyzer</title><style>
      :root{--bg:#0b0f19;--card:#131b2e;--border:#232f4b;--text:#f1f5f9;--muted:#94a3b8;--accent:#3b82f6;--win:#10b981;--draw:#f59e0b;--loss:#ef4444}
      *{box-sizing:border-box;margin:0;padding:0}body{background:var(--bg);color:var(--text);font-family:system-ui,sans-serif;padding:14px;max-width:720px;margin:auto}
      header{display:flex;justify-content:space-between;align-items:center;padding:10px 0 16px;border-bottom:1px solid var(--border);margin-bottom:14px;gap:8px;flex-wrap:wrap}
      h1{font-size:1.15rem}.badge{background:rgba(16,185,129,.15);color:#34d399;font-size:.72rem;padding:4px 10px;border-radius:99px;border:1px solid rgba(16,185,129,.3);font-weight:600}
      .tabs{display:flex;gap:8px;margin-bottom:14px}.tab{flex:1;padding:10px;background:var(--card);border:1px solid var(--border);color:var(--muted);border-radius:8px;font-weight:600;cursor:pointer;text-align:center}.tab.active{background:var(--accent);color:#fff;border-color:var(--accent)}
      .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:12px}.league{font-size:.75rem;color:var(--muted);display:flex;justify-content:space-between;margin-bottom:10px}
      .teams{display:flex;justify-content:space-between;align-items:center;font-weight:600;font-size:.95rem;gap:8px}.team{flex:1;display:flex;align-items:center;gap:8px}.team.away{justify-content:flex-end;text-align:right}.team img{width:22px;height:22px;object-fit:contain}
      .vs{font-size:.75rem;color:var(--muted);background:#1e293b;padding:4px 8px;border-radius:6px}.btn{width:100%;margin-top:12px;padding:9px;background:#1e293b;border:1px solid #334155;color:#e2e8f0;border-radius:8px;font-weight:600;cursor:pointer;font-size:.85rem}



      
