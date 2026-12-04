let c = { t: 0, body: "" };

export default {
  async fetch(req, env) {
    const h = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*"
    };
    if (!env.API_KEY) {
      return new Response('{"error":"no key"}', { headers: h });
    }
    if (Date.now() - c.t > 60000) {
      const r = await fetch(
        "https://v3.football.api-sports.io/fixtures?live=all",
        { headers: { "x-apisports-key": env.API_KEY } }
      );
      const d = await r.json();
      const matches = (d.response || []).map(f => ({
        id: f.fixture.id,
        league: f.league.name,
        min: f.fixture.status.elapsed,
        home: f.teams.home.name,
        away: f.teams.away.name,
        hg: f.goals.home || 0,
        ag: f.goals.away || 0
      }));
      c = { t: Date.now(), body: JSON.stringify({ matches }) };
    }
    return new Response(c.body, { headers: h });
  }
};
