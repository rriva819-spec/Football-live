
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/api/live") {
      if (!env.API_KEY) {
        return new Response(JSON.stringify({ matches: [], err: "No API_KEY" }), {
          headers: { "Content-Type": "application/json" }
        });
      }
      try {
        const r = await fetch("https://v3.football.api-sports.io/fixtures?live=all", {
          headers: { "x-apisports-key": env.API_KEY },
          cf: { cacheTtl: 60, cacheEverything: true }
        });
        const d = await r.json();
        const matches = (d.response || []).map(f => ({
          league: f.league?.name || "",
          min: f.fixture?.status?.elapsed ?? "",
          status: f.fixture?.status?.short || "",
          home: f.teams?.home?.name || "",
          away: f.teams?.away?.name || "",
          hg: f.goals?.home ?? 0,
          ag: f.goals?.away ?? 0
        }));
        return new Response(JSON.stringify({ matches }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (e) {
        return new Response(JSON.stringify({ matches: [], err: "Fetch failed" }), {
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Live Football</title><style>
body{margin:0;background:#0d1117;color:#e6edf3;font-family:sans-serif;padding:14px}
.top{display:flex;gap:8px;margin-bottom:14px}
input,button{padding:10px;border-radius:8px;border:1px solid #30363d;background:#161b22;color:#fff}
input{flex:1} button{background:#238636;border:0;font-weight:700}
.card{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:12px;margin-bottom:10px}
.meta{font-size:12px;color:#8b949e;display:flex;justify-content:space-between;margin-bottom:6px}
.row{display:flex;justify-content:space-between;align-items:center;font-weight:700}
.score{background:#0d1117;padding:4px 10px;border-radius:6px;color:#58a6ff}
.empty{text-align:center;color:#8b949e;padding:30px 10px}
</style></head><body>
<div class="top"><input id="q" placeholder="Search team or league..."><button onclick="load()">Refresh</button></div>
<div id="list" class="empty">Loading...</div>
<script>
let all=[];
function render(){
 const k=document.getElementById('q').value.toLowerCase().trim();
 const f=all.filter(m=>(m.home+m.away+m.league).toLowerCase().includes(k));
 const el=document.getElementById('list');
 if(!f.length){el.className='empty';el.textContent='No live matches right now';return;}
 el.className='';
 el.innerHTML=f.map(m=>\`<div class="card"><div class="meta"><span>\${m.league}</span><span>\${m.status} \${m.min?m.min+"'":""}</span></div><div class="row"><span>\${m.home}</span><span class="score">\${m.hg} - \${m.ag}</span><span>\${m.away}</span></div></div>\`).join('');
}
async function load(){
 document.getElementById('list').textContent='Loading...';
 const r=await fetch('/api/live'); const d=await r.json();
 all=d.matches||[]; render();
}
document.getElementById('q').addEventListener('input',render);
load();
</script></body></html>`;

    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
};
