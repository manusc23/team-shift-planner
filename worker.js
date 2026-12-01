// Shift planner API: a tiny shared store for one small team, on Cloudflare Workers + D1.
// Data is kept per team code. The code itself is never stored, only its hash.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};
const PATH_OK = /^(config\/main|(requests|monthmeta|schedules|drafts)\/[A-Za-z0-9_-]{1,40})$/;
const MAX_DOC = 60000;
const MAX_ROWS = 600;

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('shiftplan:v1:' + s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 40);
}
function prevMonth(ym) {
  let [y, m] = ym.split('-').map(Number);
  m -= 1;
  if (m < 1) { m = 12; y -= 1; }
  return y + '-' + String(m).padStart(2, '0');
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const j = (o, s = 200) =>
      new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS } });
    try {
      const url = new URL(req.url);
      const route = url.pathname.replace(/\/+$/, '');
      const q = url.searchParams;
      let body = {};
      if (req.method === 'POST') {
        const t = await req.text();
        if (t.length > 120000) return j({ error: 'too_big' }, 413);
        body = t ? JSON.parse(t) : {};
      }
      const raw = String((req.method === 'POST' ? body.c : q.get('c')) || '');
      const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length < 8 || code.length > 64) return j({ error: 'bad_code' }, 400);
      const team = await sha(code);
      const db = env.DB;
      const now = Date.now();
      const exists = async () => !!(await db.prepare('SELECT 1 AS x FROM teams WHERE team=?').bind(team).first());

      if (route === '/api/create') {
        if (req.method !== 'POST') return j({ error: 'method' }, 405);
        if (await exists()) return j({ error: 'exists' }, 409);
        await db.prepare('INSERT INTO teams(team, created) VALUES(?, ?)').bind(team, now).run();
        return j({ ok: true });
      }
      if (!(await exists())) return j({ error: 'unknown_team' }, 404);

      const stat = async () => {
        const r = await db.prepare('SELECT COALESCE(MAX(updated),0) AS m, COUNT(*) AS n FROM docs WHERE team=?').bind(team).first();
        return r;
      };

      if (route === '/api/join') return j({ ok: true });

      if (route === '/api/ver') {
        const r = await stat();
        return j({ v: r.m + ':' + r.n });
      }

      if (route === '/api/bulk') {
        const ym = q.get('ym') || '';
        if (!/^\d{4}-\d{2}$/.test(ym)) return j({ error: 'bad_ym' }, 400);
        const prev = prevMonth(ym);
        const r = await stat();
        const rs = await db
          .prepare("SELECT path, data FROM docs WHERE team=? AND (path IN ('config/main', ?, ?, ?, ?, ?) OR path LIKE ? ESCAPE '\\')")
          .bind(team, 'monthmeta/' + ym, 'schedules/' + ym, 'drafts/' + ym, 'schedules/' + prev, 'drafts/' + prev, 'requests/' + ym + '\\_%')
          .all();
        const docs = {};
        for (const row of rs.results || []) {
          try { docs[row.path] = JSON.parse(row.data); } catch (e) { /* skip */ }
        }
        return j({ v: r.m + ':' + r.n, docs });
      }

      if (route === '/api/doc') {
        const p = q.get('p') || '';
        if (!PATH_OK.test(p)) return j({ error: 'bad_path' }, 400);
        const row = await db.prepare('SELECT data FROM docs WHERE team=? AND path=?').bind(team, p).first();
        return j({ data: row ? JSON.parse(row.data) : null });
      }

      if (route === '/api/set') {
        if (req.method !== 'POST') return j({ error: 'method' }, 405);
        const p = String(body.p || '');
        if (!PATH_OK.test(p) || !body.data || typeof body.data !== 'object') return j({ error: 'bad_request' }, 400);
        const data = JSON.stringify(body.data);
        if (data.length > MAX_DOC) return j({ error: 'too_big' }, 413);
        const r = await stat();
        const had = await db.prepare('SELECT 1 AS x FROM docs WHERE team=? AND path=?').bind(team, p).first();
        if (!had && r.n >= MAX_ROWS) return j({ error: 'full' }, 413);
        const upd = Math.max(now, r.m + 1);
        await db
          .prepare('INSERT INTO docs(team, path, data, updated) VALUES(?, ?, ?, ?) ON CONFLICT(team, path) DO UPDATE SET data=excluded.data, updated=excluded.updated')
          .bind(team, p, data, upd)
          .run();
        return j({ ok: true });
      }

      if (route === '/api/del') {
        if (req.method !== 'POST') return j({ error: 'method' }, 405);
        const p = String(body.p || '');
        if (!PATH_OK.test(p)) return j({ error: 'bad_path' }, 400);
        await db.prepare('DELETE FROM docs WHERE team=? AND path=?').bind(team, p).run();
        return j({ ok: true });
      }

      return j({ error: 'not_found' }, 404);
    } catch (e) {
      return j({ error: 'server' }, 500);
    }
  },
};
