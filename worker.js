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


      if (route === '/api/ics') {
        const mid = String(q.get('m') || '');
        const tx = (s, st = 200) => new Response(s, { status: st, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(mid)) return tx('bad member', 400);
        const getDoc = async (p) => { const r = await db.prepare('SELECT data FROM docs WHERE team=? AND path=?').bind(team, p).first(); try { return r ? JSON.parse(r.data) : null; } catch (e) { return null; } };
        const cfg = (await getDoc('config/main')) || {};
        const sh = cfg.shifts || { AM: { start: '09:00', end: '17:30', brk: 30 }, PM: { start: '10:30', end: '19:00', brk: 30 } };
        const me = (cfg.members || []).find((x) => x.id === mid);
        if (!me) return tx('unknown member', 404);
        const hmn = (s) => { const a = String(s).split(':'); return +a[0] + (+a[1]) / 60; };
        const p2 = (n) => String(n).padStart(2, '0');
        const ft = (x) => { const h = Math.floor(x + 1e-9); return p2(h) + p2(Math.round((x - h) * 60)); };
        const shiftH = hmn(sh.AM.end) - hmn(sh.AM.start) - (sh.AM.brk || 0) / 60;
        const d0 = new Date(now); let ym = d0.getUTCFullYear() + '-' + p2(d0.getUTCMonth() + 1);
        const months = [prevMonth(ym)];
        for (let k = 0; k < 4; k++) { months.push(ym); let [y, m] = ym.split('-').map(Number); m += 1; if (m > 12) { m = 1; y += 1; } ym = y + '-' + p2(m); }
        const stamp = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
        const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Team Shift Planner//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Work shifts (' + String(me.name || '').replace(/[,;\n]/g, ' ') + ')', 'X-WR-TIMEZONE:Europe/Warsaw', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
        for (const m of months) {
          const pub = await getDoc('schedules/' + m);
          if (!pub || !pub.cells || !pub.cells[mid]) continue;
          const rq = me.civil ? await getDoc('requests/' + m + '_' + mid) : null;
          for (const date of Object.keys(pub.cells[mid]).sort()) {
            const v = pub.cells[mid][date];
            if (v !== 'AM' && v !== 'PM') continue;
            let hrs = me.civil && rq && rq.hours && rq.hours[date] > 0 ? rq.hours[date] : 0;
            let a = hmn(sh[v].start), b = hmn(sh[v].end);
            const isFull = !!(me.civil && rq && rq.days && rq.days[date] === 'CFULL');
            if (isFull) { a = hmn(sh.AM.start); b = hmn(sh.PM.end); }
            else if (hrs && hrs < shiftH) { if (v === 'AM') b = a + hrs; else a = b - hrs; }
            const dd = date.replace(/-/g, '');
            L.push('BEGIN:VEVENT', 'UID:' + date + '-' + mid + '@shiftplan', 'DTSTAMP:' + stamp, 'DTSTART:' + dd + 'T' + ft(a) + '00', 'DTEND:' + dd + 'T' + ft(b) + '00',
              'SUMMARY:' + (isFull ? 'Work: full day' : v === 'AM' ? 'Work: morning shift' : 'Work: evening shift'), 'DESCRIPTION:' + (isFull ? 'Full day' : (v === 'AM' ? 'Morning' : 'Evening') + ' shift'), 'TRANSP:OPAQUE', 'END:VEVENT');
          }
        }
        L.push('END:VCALENDAR');
        return new Response(L.join('\r\n') + '\r\n', { status: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': 'inline; filename="shifts.ics"', ...CORS } });
      }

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
          .prepare("SELECT path, data FROM docs WHERE team=? AND (path IN ('config/main', ?, ?, ?, ?, ?) OR path LIKE ? ESCAPE '\\' OR path LIKE 'requests/prof\\_%' ESCAPE '\\')")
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
