// Zim365 concierge API. Runs as a Neon Function, next to the database.
// DATABASE_URL is injected by Neon at run time: there are no secrets in this file.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
const U = new URL(process.env.DATABASE_URL); U.pathname = '/' + (process.env.DB_NAME || 'zim365');
const EP = process.env.SQL_URL || 'https://' + U.hostname.replace(/^[^.]+/, 'api') + '/sql';
async function sql(body) {
  const r = await fetch(EP, { method: 'POST', headers: { 'Neon-Connection-String': U.href }, body: JSON.stringify(body) }), j = await r.json();
  if (!r.ok) throw Object.assign(Error(j.message || 'Database error'), { db: j.code || 1 });
  return j;
}
const q = async (query, params = []) => (await sql({ query, params })).rows;
const rows = async (s, p) => { const j = (await q(`select coalesce(jsonb_agg(x),'[]')::text j from (${s}) x`, p))[0].j; return typeof j == 'string' ? JSON.parse(j) : j; };
const sha = s => createHash('sha256').update(s).digest('hex'), rnd = () => randomBytes(24).toString('base64url');
const pw = (p, s = randomBytes(16).toString('hex')) => s + ':' + scryptSync(p, s, 32).toString('hex');
const pwOk = (p, h) => { const a = Buffer.from(pw(p, h.split(':')[0])), b = Buffer.from(h); return a.length == b.length && timingSafeEqual(a, b); };
const bad = (m, s = 400) => { throw Object.assign(Error(m), { http: s }); };

// app field -> column:kind
const M = {
  brand: ['brands', 'name logo wa=whatsapp:tel email web=website ord=sort:numeric'],
  trip: ['trips', 'title brand=brand_id tag=brand_tag place start=start_date:date end=end_date:date stay status size=group_size:int img=image demo=is_demo:boolean wx=weather_at'],
  guest: ['guests', 'name=full_name trip=trip_id role phone:tel email dietary notes=vip_notes photo ord=sort:numeric joined=whatsapp_optin_at:ms tok=join_token:ro'],
  vendor: ['suppliers', 'name cat=category:item_type contact=contact_person wa=whatsapp email web=website about img=image hours=reconfirm_hours:n0 demo=is_demo:boolean ord=sort:numeric tok=portal_token:ro'],
  item: ['itinerary_items', 'title type:item_type trip=trip_id date=item_date:date start=start_time:time end=end_time:time loc=location meet=meeting_point map=map_url dir=flight_direction fno=flight_number from=flight_from to=flight_to term=terminal driver=driver_name dtel=driver_phone car=vehicle plate=number_plate tbc=time_to_check:boolean img=image pax=guest_count:int dress bring note vendor=supplier_id vst=provider_status:provider_status ref=booking_ref reply=supplier_reply cost pay=payment_status contact=day_contact ctel=day_contact_phone req=special_requests priv=private_notes ord=sort:numeric'],
  pack: ['packing_items', 'text=label group=category months:ints ord=sort:numeric'],
  tpl: ['message_templates', 'name text=body ord=sort:numeric'],
  note: ['team_notes', 'item=item_id by=author text=body at=created_at:ms'],
  log: ['sent_marks', 'by=marked_by at=marked_at:ms'],
};
for (const k in M) M[k][1] = M[k][1].split(' ').map(s => { const [a, kind = 'text'] = s.split(':'), [f, c = f] = a.split('='); return [f, c, kind]; });
const out = (t, r, only) => { const d = {}; for (const [f, c, k] of M[t][1]) { const v = r[c]; if (v == null || (only && !only.includes(f))) continue; d[f] = k == 'time' ? v.slice(0, 5) : k == 'ms' ? Date.parse(v) : k == 'ints' ? v.join(',') : v; } return d; };
const doc = (type, id, data) => ({ type, id, data });
const DEF = { boolean: false, numeric: 0, n0: 0 };
function inn(k, v) {
  if (k == 'boolean') return String(!!v && v !== 'false');
  if (v === '' || v == null || (k == 'int' && !+v)) return k in DEF ? String(DEF[k]) : null;
  if (k == 'ms') return new Date(+v).toISOString();
  if (k == 'ints') { const n = String(v).split(/\D+/).filter(Boolean); return n.length ? '{' + n + '}' : null; }
  if (k == 'tel') { const n = String(v).replace(/\D/g, ''); return n ? '+' + n : null; }
  return String(v).slice(0, 6000);
}
const CAST = { n0: 'int', ms: 'timestamptz', ints: 'int[]', tel: 'text' };
function upsert(t, id, d) {
  const C = M[t][1].filter(c => c[2] != 'ro'), cols = C.map(c => c[1]), p = [id, ...C.map(([f, , k]) => inn(k, d[f]))];
  return { query: `insert into ${M[t][0]}(id,${cols}) values($1,${C.map(([, , k], i) => `$${i + 2}::${CAST[k] || k}`)}) on conflict(id) do update set ${cols.map(c => `${c}=excluded.${c}`)}`, params: p };
}
const setting = async () => (await rows(`select value from app_settings where key='site'`))[0]?.value || {};

async function data(me) {
  const S = await setting();
  if (me.kind == 'team') {
    const L = await Promise.all(Object.keys(M).map(async t => (await rows(`select * from ${M[t][0]}`)).map(r => doc(t, r.id, out(t, r))))), D = L.flat(), G = {};
    for (const x of await rows('select * from item_guests')) (G[x.item_id] ??= []).push(x.guest_id);
    for (const x of D) if (x.type == 'item') x.data.who = G[x.id] || [];
    return [...D, doc('settings', 'site', S)];
  }
  const pub = doc('settings', 'site', { agency: S.agency, wa: S.wa, email: S.email, names: me.kind == 'guest' || S.names !== false });
  if (me.kind == 'guest') {
    const g = (await rows('select * from guests where id=$1', [me.ref]))[0]; if (!g) return [];
    const [t, n, I, V, P] = await Promise.all([rows('select * from trips where id=$1', [g.trip_id]), rows('select count(*) n from guests where trip_id=$1', [g.trip_id]),
      rows(`select i.*, exists(select 1 from item_guests x where x.item_id=i.id) own from itinerary_items i where trip_id=$1 and (not exists(select 1 from item_guests x where x.item_id=i.id) or exists(select 1 from item_guests x where x.item_id=i.id and x.guest_id=$2))`, [g.trip_id, g.id]),
      rows(`select * from suppliers where id in (select supplier_id from itinerary_items where trip_id=$1) and category='hotel'`, [g.trip_id]), rows('select * from packing_items')]), B = await rows('select * from brands where id=$1', [t[0].brand_id]);
    const F = 'title type trip date start end loc meet map dir fno from to term driver dtel car plate tbc img dress bring note vendor'.split(' ');
    return [doc('trip', t[0].id, { ...out('trip', t[0]), size: t[0].group_size || n[0].n }), doc('guest', g.id, out('guest', g, ['name', 'trip', 'phone', 'dietary', 'photo', 'joined'])),
      ...I.map(r => doc('item', r.id, { ...out('item', r, F), who: r.own ? [g.id] : [] })), ...V.map(r => doc('vendor', r.id, out('vendor', r, ['name', 'cat', 'wa', 'contact']))), ...P.map(r => doc('pack', r.id, out('pack', r))), ...B.map(r => doc('brand', r.id, out('brand', r, ['name', 'logo', 'wa', 'email']))), pub];
  }
  const v = (await rows('select * from suppliers where id=$1', [me.ref]))[0]; if (!v) return [];
  const I = await rows(`select i.*, t.group_size, b.name as by, coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'n',g.full_name,'d',g.dietary) order by g.sort) from guests g where g.trip_id=i.trip_id and (not exists(select 1 from item_guests x where x.item_id=i.id) or exists(select 1 from item_guests x where x.item_id=i.id and x.guest_id=g.id))),'[]') gs, exists(select 1 from item_guests x where x.item_id=i.id) own from itinerary_items i join trips t on t.id=i.trip_id left join brands b on b.id=t.brand_id where i.supplier_id=$1 and t.status='Live' and i.item_date>=current_date-1`, [v.id]);
  const F = 'title type date start end loc meet dir fno from to term driver dtel car plate tbc note vendor vst ref reply req contact ctel'.split(' '), D = I.map(r => r.item_date).sort(), G = {};
  const items = I.map(r => { r.gs.forEach(g => G[g.id] = { trip: 's', name: S.names === false ? 'Guest' : g.n, dietary: g.d || '' }); return doc('item', r.id, { ...out('item', r, F), trip: 's', by: r.by || '', who: r.gs.map(g => g.id), pax: r.guest_count || (!r.own && r.group_size) || r.gs.length }); });
  return [doc('trip', 's', { title: 'Your bookings', start: D[0] || '2026-12-27', end: D.at(-1) || '2026-12-27', status: 'Live' }), doc('vendor', v.id, out('vendor', v, ['name', 'cat'])), ...Object.entries(G).map(([id, d]) => doc('guest', id, d)), ...items, pub];
}

async function save(me, { type, id, data: d = {}, del }) {
  if (!/^[\w.-]{1,90}$/.test(id || '')) bad('Bad id');
  if (me.kind == 'guest') {
    if (type != 'guest' || id != me.ref || del) bad('Not allowed', 403);
    const p = inn('tel', d.phone); if (!/^\+[1-9]\d{8,14}$/.test(p || '')) bad('Check the number');
    return q('update guests set phone=$2, whatsapp_optin_at=now(), whatsapp_optout_at=null where id=$1', [id, p]);
  }
  if (me.kind == 'supplier') {
    if (type != 'item' || del || !['confirmed', 'delayed', 'issue'].includes(d.vst)) bad('Not allowed', 403);
    const r = await q('update itinerary_items set provider_status=$3::provider_status, supplier_reply=$4 where id=$1 and supplier_id=$2 returning id', [id, me.ref, d.vst, String(d.reply || '').slice(0, 400)]);
    return r.length || bad('Not allowed', 403);
  }
  if (type == 'settings') return q(`insert into app_settings values('site',$1::jsonb) on conflict(key) do update set value=excluded.value`, [JSON.stringify(d)]);
  if (!M[type]) bad('Unknown type');
  if (del) return q(`delete from ${M[type][0]} where id=$1`, [id]);
  if (type == 'trip') { d.end = d.end || d.start; d.status = d.status || 'Draft'; }
  if (type == 'item') d.vst = d.vst || 'pending';
  const L = [upsert(type, id, d)];
  if (type == 'item') L.push({ query: 'delete from item_guests where item_id=$1', params: [id] }, { query: `insert into item_guests select $1,id from guests where id=any(string_to_array($2,',')) and trip_id=$3 on conflict do nothing`, params: [id, (d.who || []).join(','), d.trip] });
  return sql({ queries: L });
}

const cookie = (v, days) => `s365=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${days * 86400}`;
async function open(kind, ref, days) { const t = rnd(); await q(`insert into sessions(hash,kind,ref,expires_at) values($1,$2,$3,now()+make_interval(days=>$4::int))`, [sha(t), kind, ref, String(days)]); return cookie(t, days); }
async function who(req) {
  const c = /(?:^|;\s*)s365=([\w-]+)/.exec(req.headers.get('cookie') || ''); if (!c) return null;
  return (await rows(`select s.hash,s.kind,s.ref,u.full_name as name,u.role from sessions s left join users u on s.kind='team' and u.id::text=s.ref where s.hash=$1 and s.expires_at>now() and (s.kind<>'team' or u.active)`, [sha(c[1])]))[0] || null;
}
async function limit(key, n) {
  const r = await rows(`select count(*) n from login_attempts where key=$1 and at>now()-interval '15 minutes'`, [key]);
  if (r[0].n >= n) bad('Too many tries. Wait 15 minutes and try again.', 429);
}
const pass = p => { if (typeof p != 'string' || p.length < 10 || p.length > 200) bad('Use a password of at least 10 characters.'); return pw(p); };
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...h } });

// Forecasts come from MET Norway (CC BY 4.0). Their terms ask for a named app, 4 decimals at most and no repeat before Expires.
const WX = process.env.WX_URL || 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
async function weather(me, u) {
  const n = k => u.get(k) ? Math.round(+u.get(k) * 100) / 100 : NaN, la = n('lat'), lo = n('lon'); if (!(Math.abs(la) <= 90 && Math.abs(lo) <= 180)) bad('Choose a place first.');
  const id = la + ',' + lo, c = (await rows('select data,modified,expires_at>now() ok from weather_cache where id=$1', [id]))[0]; if (c?.ok) return c.data;
  const k = 'w:' + me.kind + me.ref; await limit(k, 60); await q('insert into login_attempts(key) values($1)', [k]);
  try {
    const r = await fetch(`${WX}?lat=${la}&lon=${lo}`, { headers: { 'user-agent': '365TravelApp/1.0 https://zim365-concierge.vercel.app', ...(c?.modified ? { 'if-modified-since': c.modified } : {}) }, signal: AbortSignal.timeout(9000) });
    if (r.status != 304 && !r.ok) throw Error('Forecast source said ' + r.status);
    const ex = new Date(Math.max(Date.parse(r.headers.get('expires')) || 0, Date.now() + 18e5)).toISOString();
    if (r.status == 304) { await q('update weather_cache set expires_at=$2::timestamptz where id=$1', [id, ex]); return c.data; }
    const p = (await r.json()).properties, d = { at: p.meta.updated_at, s: p.timeseries.map(({ time, data: x }) => { const i = x.instant.details, a = x.next_1_hours, b = x.next_6_hours, t = x.next_12_hours; return { t: time, c: i.air_temperature, f: i.apparent_air_temperature, h: i.relative_humidity, w: i.wind_speed, u: i.ultraviolet_index_clear_sky, r1: a?.details?.precipitation_amount, s1: a?.summary?.symbol_code, r6: b?.details?.precipitation_amount, s6: b?.summary?.symbol_code, x: b?.details?.air_temperature_max, n: b?.details?.air_temperature_min, s12: t?.summary?.symbol_code }; }) };
    await sql({ queries: [{ query: 'insert into weather_cache values($1,$2::jsonb,$3,$4::timestamptz) on conflict(id) do update set data=excluded.data,modified=excluded.modified,expires_at=excluded.expires_at', params: [id, JSON.stringify(d), r.headers.get('last-modified'), ex] }, { query: `delete from weather_cache where expires_at<now()-interval '3 days'`, params: [] }] });
    return d;
  } catch (e) { console.error('weather', e.message); return c ? c.data : bad('The forecast is not available right now. Try again in a few minutes.', 502); }
}

async function route(req) {
  const p = new URL(req.url).pathname.replace(/^\/api/, '').replace(/\/$/, ''), post = req.method == 'POST';
  const ph = /^\/photo\/([a-f0-9]{32})$/.exec(p);
  if (ph && !post) { const r = (await q(`select mime, encode(data,'base64') b from photos where id=$1`, [ph[1]]))[0]; return r ? new Response(Buffer.from(r.b, 'base64'), { headers: { 'content-type': r.mime, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } }) : J({ error: 'Not found' }, 404); }
  if (post && req.headers.get('x-365') != '1') bad('Not allowed', 403);
  const me = await who(req);
  if (p == '/me') return J(me ? { kind: me.kind, ref: me.ref, name: me.name, role: me.role } : { kind: null });
  if (p == '/photos' && post) {
    if (me?.kind != 'team') bad('Sign in first', 401);
    const b = Buffer.from(await req.arrayBuffer()); if (b.length > 2e6) bad('That photo is too large.', 413); const mime = b.readUInt16BE(0) == 0xffd8 ? 'image/jpeg' : b.readUInt32BE(0) == 0x89504e47 ? 'image/png' : bad('Use a JPEG or PNG picture.');
    const id = randomBytes(16).toString('hex'); await q(`insert into photos(id,mime,data) values($1,$3,decode($2,'base64'))`, [id, b.toString('base64'), mime]); return J({ id });
  }
  const b = post ? await req.json().catch(() => ({})) : {};
  if (post && p == '/enter') {
    const t = String(b.token || ''), g = b.kind == 'guest', r = (await rows(g ? 'select id from guests where join_token=$1' : 'select id from suppliers where portal_token=$1', [t]))[0];
    if (!r) bad('This link does not work any more. Ask your concierge for a new one.', 404);
    return J({ ok: 1 }, 200, { 'set-cookie': await open(g ? 'guest' : 'supplier', r.id, 120) });
  }
  if (post && p == '/login') {
    const e = String(b.email || '').trim().toLowerCase(); await limit('e:' + e, 8);
    const u = (await rows('select id,password_hash from users where email=$1 and active', [e]))[0], ok = pwOk(String(b.password || ''), u?.password_hash || pw('none', '00')) && u?.password_hash;
    if (!ok) { await q('insert into login_attempts(key) values($1)', ['e:' + e]); bad('That email and password did not match.', 401); }
    return J({ ok: 1 }, 200, { 'set-cookie': await open('team', u.id, 30) });
  }
  if (post && p == '/setup') {
    const e = String(b.email || '').trim().toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(e)) bad('Enter your email address.');
    const h = pass(b.password), u = (await rows('select id from users where invite_hash=$1 and invite_expires>now() and active', [sha(String(b.token || ''))]))[0]; if (!u) bad('This invite has expired or was already used.', 404);
    await q('update users set email=$2,password_hash=$3,invite_hash=null,invite_expires=null where id=$1::uuid', [u.id, e, h]); await q(`delete from sessions where kind='team' and ref=$1`, [u.id]);
    return J({ ok: 1 }, 200, { 'set-cookie': await open('team', u.id, 30) });
  }
  if (post && p == '/logout') { if (me) await q('delete from sessions where hash=$1', [me.hash]); return J({ ok: 1 }, 200, { 'set-cookie': cookie('', 0) }); }
  if (!me) bad('Sign in first', 401);
  if (p == '/data') return J(await data(me));
  if (p == '/weather' && !post) return J(await weather(me, new URL(req.url).searchParams));
  if (post && p == '/save') { await save(me, b); return J({ ok: 1 }); }
  if (me.kind != 'team') bad('Not allowed', 403);
  if (p == '/photos') return J(await rows('select id,mime from photos order by created_at'));
  if (p == '/team') return J(await rows('select id,full_name as name,role,active,password_hash is not null as ready from users order by created_at,full_name'));
  if (post && me.role != 'admin') bad('Only an admin can do that.', 403);
  if (post && p == '/invite') {
    let id = b.id; if (!id) { const n = String(b.name || '').trim(); if (!n) bad('Enter a name.'); id = (await q('insert into users(full_name) values($1) returning id::text', [n.slice(0, 80)]))[0].id; }
    const t = rnd(); await q(`update users set invite_hash=$2,invite_expires=now()+interval '3 days',active=true where id=$1::uuid`, [id, sha(t)]); return J({ token: t });
  }
  if (post && p == '/remove') { if (b.id == me.ref) bad('You cannot remove yourself.'); await q('update users set active=false,password_hash=null,invite_hash=null where id=$1::uuid', [b.id]); await q(`delete from sessions where kind='team' and ref=$1`, [b.id]); return J({ ok: 1 }); }
  return J({ error: 'Not found' }, 404);
}
export default { async fetch(req) { try { return await route(req); } catch (e) { if (!e.http) console.error(e.db || '', e.message); return J({ error: e.http ? e.message : e.db ? 'That could not be saved. Check the dates and details.' : 'Something went wrong.' }, e.http || (e.db ? 400 : 500)); } } };
