// 365 automatic service: sends due WhatsApp messages, receives replies, follows live flights. A second Neon Function ("auto").
// Runs every 5 minutes from a Neon schedule trigger. Keys are typed by the admin in the app and stored encrypted; this file holds no secrets.
import { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
const U = new URL(process.env.DATABASE_URL); U.pathname = '/' + (process.env.DB_NAME || 'zim365');
const EP = process.env.SQL_URL || 'https://' + U.hostname.replace(/^[^.]+/, 'api') + '/sql', GRAPH = process.env.GRAPH_URL || 'https://graph.facebook.com/v26.0', FR = process.env.FR_URL || 'https://fr24api.flightradar24.com/api', SITE = 'https://zim365-concierge.vercel.app';
async function sql(body) { const r = await fetch(EP, { method: 'POST', headers: { 'Neon-Connection-String': U.href }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw Object.assign(Error(j.message || 'Database error'), { db: j.code || 1 }); return j; }
const q = async (query, params = []) => (await sql({ query, params })).rows, sha = s => createHash('sha256').update(s).digest('hex');
const rows = async (s, p) => { const j = (await q(`select coalesce(jsonb_agg(x),'[]')::text j from (${s}) x`, p))[0].j; return typeof j == 'string' ? JSON.parse(j) : j; };
const bad = (m, s = 400) => { throw Object.assign(Error(m), { http: s }); }, J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/* ---- keys ---- */
const KEY = createHash('sha256').update('365-connections:' + (process.env.CONN_KEY || U.password)).digest();
const seal = o => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', KEY, iv), b = Buffer.concat([c.update(JSON.stringify(o)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64'); };
const unseal = s => { try { const b = Buffer.from(s || '', 'base64'), d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return JSON.parse(d.update(b.subarray(28), undefined, 'utf8') + d.final('utf8')); } catch { return {}; } };
const conn = async id => { const r = (await rows('select * from connections where id=$1', [id]))[0]; return r ? { ...r, ...r.data, key: unseal(r.secret) } : { key: {} }; };
const mark = (id, err) => q(`update connections set error=$2, ok_at=case when $2::text is null then now() else ok_at end where id=$1`, [id, err]);

/* ---- WhatsApp Cloud API ---- */
async function graph(c, path, body) {
  const r = await fetch(GRAPH + '/' + path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + c.key.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(j.error?.error_user_msg || j.error?.message || 'WhatsApp did not answer.'), { wa: j.error?.code || r.status }); return j;
}
const STOP = 'Reply STOP to end these messages.', OPEN = { type: 'URL', text: 'Open my trip', url: SITE + '/g/{{1}}', example: [SITE + '/g/abc123'] };
const T = { // name: [body, examples, buttons]
  t365_welcome: ['Hello {{name}}, your trip {{trip}} with {{agency}} begins on {{date}}. Your full plan is in your trip app. Reply here any time if you need help.', { name: 'Rudo', trip: 'Victoria Falls Break', agency: '365 Travel', date: 'Mon 4 Jan' }, 'g'],
  t365_packing: ['Hello {{name}}, {{trip}} starts on {{date}}. What to pack: {{list}}. Please also check your visa and entry papers before you travel.', { name: 'Rudo', trip: 'Victoria Falls Break', date: 'Mon 4 Jan', list: 'Hat, sunscreen, light raincoat' }, 'g'],
  t365_day: ['Hello {{name}}, here is your plan for {{day}}: {{plan}}. Reply here if you need anything.', { name: 'Rudo', day: 'Mon 4 Jan', plan: '6:30 AM Game drive; 1:00 PM Lunch' }, 'g'],
  t365_reminder: ['Reminder from {{agency}}: {{item}} starts at {{time}} on {{date}}. Meeting place: {{place}}. Good to know: {{details}}. See you there.', { agency: '365 Travel', item: 'Sunset cruise', time: '4:00 PM', date: 'Mon 4 Jan', place: 'River jetty', details: 'Bring a light jacket' }, 'g'],
  t365_checklist: ['{{title}}. This is for {{item}} on {{date}} at {{time}}. Please check: {{list}}. You can tick these off in your trip app.'.replace(/^/, 'Checklist: '), { title: 'Before your flight', item: 'Flight home', date: 'Mon 4 Jan', time: '1:20 PM', list: 'Passport, booking reference, charger' }, 'g'],
  t365_bill: ['Hello {{name}}, your {{kind}} {{number}} for {{trip}} is ready. Total: {{amount}}. You can see it in your trip app.', { name: 'Rudo', kind: 'quotation', number: 'QUO-0001', trip: 'Victoria Falls Break', amount: 'US$450' }, 'g'],
  t365_provider: ['Booking reminder from {{agency}}: {{item}} on {{date}} at {{time}}. Place: {{place}}. Guests: {{guests}}. Reference: {{ref}}. Notes: {{notes}}. Please tap a button to reply.', { agency: '365 Travel', item: 'Game drive', date: 'Mon 4 Jan', time: '6:30 AM', place: 'Lodge reception', guests: '4', ref: 'GD12', notes: 'one vegetarian' }, 'p'],
  t365_flight: ['Flight update from {{agency}}: {{flight}} on {{date}}. {{status}}. Please plan the pick-up around this time.', { agency: '365 Travel', flight: 'FA331 from Johannesburg', date: 'Mon 4 Jan', status: 'Now expected at 2:45 PM, 45 minutes late' }, ''],
};
const tplBody = n => { const [text, ex, b] = T[n]; return { name: n, language: 'en', category: 'utility', parameter_format: 'named', components: [{ type: 'body', text, example: { body_text_named_params: Object.entries(ex).map(([param_name, example]) => ({ param_name, example })) } }, ...(b == 'g' ? [{ type: 'footer', text: STOP }, { type: 'buttons', buttons: [OPEN] }] : b == 'p' ? [{ type: 'buttons', buttons: ['Confirm', 'Running late', 'Need to change'].map(text => ({ type: 'QUICK_REPLY', text })) }] : [])] }; };
const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 500) || '-', num = s => String(s || '').replace(/\D/g, '');
const say = (n, p) => T[n][0].replace(/{{(\w+)}}/g, (_, k) => clean(p[k]));
// Sends one message once: the row is claimed first, so a repeated run can never send it twice.
async function send(c, m) {
  const body = m.text || say(m.tpl, m.p); if (num(m.phone).length < 9) return 'skip';
  const [r] = await q(`insert into wa_messages(id,kind,trip_id,item_id,guest_id,supplier_id,phone,body) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict(id) do nothing returning id`, [m.id, m.kind, m.trip || null, m.item || null, m.guest || null, m.sup || null, num(m.phone), body]); if (!r) return 'had';
  try {
    const j = await graph(c, c.phone_id + '/messages', { messaging_product: 'whatsapp', recipient_type: 'individual', to: num(m.phone), ...(m.text ? { type: 'text', text: { body: m.text } } : { type: 'template', template: { name: m.tpl, language: { code: 'en' }, components: [{ type: 'body', parameters: Object.keys(T[m.tpl][1]).map(k => ({ type: 'text', parameter_name: k, text: clean(m.p[k]) })) }, ...(T[m.tpl][2] == 'g' ? [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: m.tok }] }] : [])] } }) });
    await q(`update wa_messages set status='sent',wamid=$2 where id=$1`, [m.id, j.messages?.[0]?.id || null]); return 'sent';
  } catch (e) {
    if (!e.wa || [190, 4, 80007, 130429, 131056, 500, 503].includes(e.wa) || (e.wa >= 200 && e.wa < 300)) { await q('delete from wa_messages where id=$1', [m.id]); throw e; } // key, limit or outage: try again on the next run
    await q(`update wa_messages set status='failed',error=$2 where id=$1`, [m.id, e.message.slice(0, 300)]); return 'failed';
  }
}

/* ---- what is due ---- */
const at = (d, t) => Date.parse(d + 'T' + String(t).slice(0, 5) + ':00+02:00'), loc = ms => new Date(ms + 72e5), day = d => new Date(d + 'T12:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(',', '');
const f12 = t => { const [h, m] = String(t).split(':'); return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`; }, clock = ms => f12(loc(ms).toISOString().slice(11, 16)), short = n => { const p = String(n || '').split(' '); return p.length > 2 && /\.$/.test(p[0]) ? p[0] + ' ' + p.at(-1) : n; };
const cfg = async () => (await rows(`select value v from app_settings where key='site'`))[0]?.v || {};
const LIVE = `t.status='Live' and t.end_date>=current_date-1 and t.start_date<=current_date+9`;
export async function due(now, sw) {
  const [S, TR, G, I, IG, V, P, C, M] = await Promise.all([cfg(), rows(`select t.*,b.name bn from trips t left join brands b on b.id=t.brand_id where ${LIVE}`), rows(`select g.* from guests g join trips t on t.id=g.trip_id where ${LIVE} order by g.sort`), rows(`select i.* from itinerary_items i join trips t on t.id=i.trip_id where ${LIVE} order by item_date,start_time`), rows('select * from item_guests'), rows('select * from suppliers'), rows('select * from packing_items order by sort'), rows('select * from checklists order by sort'), rows('select id from sent_marks')]);
  const done = new Set(M.map(x => x.id)), out = [];
  for (const t of TR) {
    const g0 = G.filter(g => g.trip_id == t.id), L = I.filter(i => i.trip_id == t.id), ag = t.bn || S.agency || '365 Travel', st = at(t.start_date, '08:00'), who = i => { const w = IG.filter(x => x.item_id == i.id).map(x => x.guest_id); return w.length ? g0.filter(g => w.includes(g.id)) : g0; };
    const push = (id, when, end, urgent, gs, tpl, p, x = {}) => { if (done.has(id) || when > now || end <= now || (!urgent && now - when > 36e6)) return; const h = loc(now).getUTCHours(); if (!urgent && (h < 7 || h >= 21)) return; out.push({ mark: id, all: gs.length, to: gs.filter(g => g.phone && g.whatsapp_optin_at && !g.whatsapp_optout_at).map(g => ({ id: id + '--' + g.id, kind: tpl.slice(5), tpl, trip: t.id, guest: g.id, phone: g.phone, tok: g.join_token, p: { ...p(g), name: short(g.full_name), agency: ag }, ...x })) }); };
    if (sw.guests) {
      push(t.id + '-welcome', st - 7 * 864e5, st, 0, g0, 't365_welcome', () => ({ trip: t.title, date: day(t.start_date) }));
      const mo = +t.start_date.slice(5, 7), pk = P.filter(x => !x.months?.length || x.months.includes(mo)).map(x => x.label); if (pk.length) push(t.id + '-packing', st - 2 * 864e5, st, 0, g0, 't365_packing', () => ({ trip: t.title, date: day(t.start_date), list: pk.join(', ') }));
      const cd = new Set, dd = new Set;
      for (const i of L) {
        const w = at(i.item_date, i.start_time), d = day(i.item_date), x = { item: i.id }, W = who(i);
        if (!dd.has(i.item_date)) { dd.add(i.item_date); const l = L.filter(z => z.item_date == i.item_date); push(t.id + '-day-' + i.item_date, at(i.item_date, S.glance || '18:00') - 864e5, at(l.at(-1).item_date, l.at(-1).start_time), 0, g0.filter(g => l.some(z => who(z).includes(g))), 't365_day', g => ({ day: d, plan: l.filter(z => who(z).includes(g)).map(z => f12(z.start_time) + ' ' + z.title + (z.time_to_check ? ' (time to be confirmed)' : '')).join('; ') })); }
        for (const c of C.filter(c => c.kind == i.type && c.hours > 0)) { const k = c.id + i.item_date + W.map(g => g.id); if (cd.has(k)) continue; cd.add(k); push(i.id + '-' + c.id, w - c.hours * 36e5, w, 0, W, 't365_checklist', () => ({ title: c.name, item: i.title, date: d, time: f12(i.start_time), list: c.items.split('\n').map(s => s.trim()).filter(Boolean).join(', ') }), x); }
        if (i.type != 'transfer' && !(i.type == 'flight' && i.flight_direction == 'in')) push(i.id + '-prep', w - (i.type == 'flight' ? 180 : +S.nudge || 75) * 6e4, w, 1, W, 't365_reminder', () => ({ item: i.title, time: f12(i.start_time), date: d, place: i.meeting_point || i.location || 'as in your plan', details: [i.dress && 'Wear ' + i.dress, i.bring && 'Bring ' + i.bring, i.note].filter(Boolean).join('. ') || 'nothing special to bring' }), x);
      }
    }
    if (sw.providers) for (const i of L) {
      const v = V.find(v => v.id == i.supplier_id); if (!v?.whatsapp || !(v.reconfirm_hours > 0) || i.type == 'flight') continue;
      const w = at(i.item_date, i.start_time), W = who(i), n = i.guest_count || (W.length == g0.length && t.group_size) || W.length, di = W.map(g => g.dietary).filter(Boolean);
      const m = (k, when, urgent) => { const id = i.id + k, h = loc(now).getUTCHours(); if (done.has(id) || when > now || w <= now || (!urgent && (now - when > 36e6 || h < 7 || h >= 21))) return; out.push({ mark: id, all: 1, to: [{ id: id + '--' + v.id, kind: 'provider', tpl: 't365_provider', trip: t.id, item: i.id, sup: v.id, phone: v.whatsapp, p: { agency: ag, item: i.title, date: day(i.item_date), time: f12(i.start_time), place: i.meeting_point || i.location, guests: n + (S.names === false || !W.length ? '' : ' (' + W.map(g => short(g.full_name)).join(', ') + ')'), ref: i.booking_ref || 'none', notes: [di.length && 'Dietary: ' + di.join('; '), i.special_requests].filter(Boolean).join('. ') || 'none' } }] }); };
      if (i.provider_status != 'confirmed') m('-vend', w - v.reconfirm_hours * 36e5, 0);
      m('-dayof', w - ({ hotel: 4, transfer: 2 }[i.type] || 3) * 36e5, 1);
    }
  }
  return out;
}

/* ---- live flights (Flightradar24) ---- */
const fno = s => { const f = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return /^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(f) ? f : ''; }, utc = s => s ? Date.parse(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z') : 0;
async function fr(c, path, p) { const r = await fetch(FR + path + '?' + new URLSearchParams(p), { headers: { accept: 'application/json', 'accept-version': 'v1', authorization: 'Bearer ' + c.key.token }, signal: AbortSignal.timeout(15000) }), j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(Error({ 401: 'The Flightradar24 key was not accepted.', 402: 'The Flightradar24 credits have run out.', 403: 'This Flightradar24 plan does not allow that.', 429: 'Flightradar24 is asking us to slow down.' }[r.status] || j.message || 'Flightradar24 did not answer.'), { fr: r.status }); return j.data || []; }
async function flights(now, c) {
  const L = (await rows(`select i.*,f.eta,f.alerted,f.checked_at,b.name bn from itinerary_items i join trips t on t.id=i.trip_id left join brands b on b.id=t.brand_id left join flight_live f on f.item_id=i.id where i.type='flight' and t.status='Live' and i.item_date between current_date-1 and current_date+1 and coalesce(i.flight_status,'') not in ('Landed','Cancelled')`)).map(i => ({ ...i, f: fno(i.flight_number), w: at(i.item_date, i.start_time) })).filter(i => i.f && now > i.w - 4 * 36e5 && now < i.w + 9 * 36e5 && !(i.flight_direction == 'out' && i.flight_status == 'Departed'));
  const out = []; for (let k = 0; k < L.length; k += 15) {
    const B = L.slice(k, k + 15), names = [...new Set(B.map(i => i.f))].join(','), R = await fr(c, '/flight-summary/light', { flights: names, flight_datetime_from: new Date(now - 20 * 36e5).toISOString().slice(0, 19), flight_datetime_to: new Date(now).toISOString().slice(0, 19) });
    const pick = i => R.filter(r => r.flight == i.f).map(r => ({ r, d: Math.abs((i.flight_direction == 'out' ? utc(r.datetime_takeoff || r.first_seen) : utc(r.datetime_landed || r.last_seen) || now) - i.w) })).filter(x => x.d < 11 * 36e5).sort((a, b) => a.d - b.d)[0]?.r, P = B.map(i => [i, pick(i)]);
    const up = P.filter(([, r]) => r?.datetime_takeoff && !r.datetime_landed && !r.flight_ended), A = up.length ? await fr(c, '/live/flight-positions/full', { flights: [...new Set(up.map(x => x[0].f))].join(','), limit: '20' }) : [];
    for (const [i, r] of P) {
      let state = i.flight_status || null, eta = null, note = null; const inb = i.flight_direction != 'out';
      if (!r) { if (now > i.w - (inb ? 30 : -20) * 6e4) note = 'Not seen in the air yet. Check with the airline.'; }
      else if (r.datetime_landed) { if (inb) { state = 'Landed'; eta = utc(r.datetime_landed); note = 'Landed at ' + clock(eta); } else { state = 'Departed'; eta = utc(r.datetime_takeoff); note = 'Took off at ' + clock(eta); } }
      else if (r.datetime_takeoff) { if (!inb) { state = 'Departed'; eta = utc(r.datetime_takeoff); note = 'Took off at ' + clock(eta); } else { eta = utc((A.find(a => a.fr24_id == r.fr24_id) || {}).eta) || (i.eta ? Date.parse(i.eta) : null); const late = eta ? Math.round((eta - i.w) / 6e4) : 0; state = late >= 20 ? 'Delayed' : 'On time'; note = eta ? `In the air, expected at ${clock(eta)}` + (late >= 20 ? `, ${late} minutes late` : '') : 'In the air'; } }
      const big = inb && eta && (state == 'Landed' ? !i.alerted || i.flight_status != 'Landed' : state == 'Delayed' && (!i.alerted || Math.abs(eta - Date.parse(i.alerted)) > 20 * 6e4));
      await q(`insert into flight_live(item_id,state,eta,note,alerted) values($1,$2,$3::timestamptz,$4,$5::timestamptz) on conflict(item_id) do update set state=excluded.state,eta=excluded.eta,note=excluded.note,alerted=coalesce(excluded.alerted,flight_live.alerted),checked_at=now()`, [i.id, state, eta ? new Date(eta).toISOString() : null, note, big ? new Date(eta).toISOString() : null]);
      if (state && state != i.flight_status) await q('update itinerary_items set flight_status=$2 where id=$1', [i.id, state]);
      if (big) out.push({ i, eta, note });
    }
  }
  return out;
}

/* ---- one run ---- */
export async function tick(now = Date.now()) {
  const [w, f, a] = await Promise.all([conn('wa'), conn('fr24'), conn('auto')]), res = { sent: 0, failed: 0, flights: 0 }, waOn = a.on && w.key.token && w.phone_id; let al = [];
  if (f.key.token && f.on !== false && loc(now).getUTCMinutes() % 10 < 5) try { al = await flights(now, f); res.flights = al.length; if (f.error) await mark('fr24', null); } catch (e) { if (!e.fr && e.db) throw e; await mark('fr24', e.message); }
  if (!waOn) return res; const n = r => { if (r == 'sent') res.sent++; if (r == 'failed') res.failed++; return r; };
  try {
    if (a.flights && al.length) { const S = await cfg(); for (const { i, eta, note } of al) {
      const X = await rows(`select x.id,x.supplier_id,coalesce(x.driver_phone,s.whatsapp) ph from itinerary_items x left join suppliers s on s.id=x.supplier_id where x.trip_id=$1 and x.type='transfer' and x.item_date=$2 and x.start_time between $3::time-interval '1 hour' and $3::time+interval '4 hours'`, [i.trip_id, i.item_date, i.start_time]), p = { agency: i.bn || S.agency || '365 Travel', flight: i.f + (i.flight_from ? ' from ' + i.flight_from : ''), date: day(i.item_date), status: note }, tag = i.id + '-air-' + Math.round(eta / 3e5);
      for (const [ph, sup] of [[S.wa, null], ...X.map(x => [x.ph, x.supplier_id])]) if (ph) n(await send(w, { id: tag + '--' + num(ph), kind: 'flight', tpl: 't365_flight', trip: i.trip_id, item: i.id, sup, phone: ph, p }));
    } }
    for (const d of await due(now, a)) { let ok = 0; for (const m of d.to) { if (res.sent + res.failed >= 80) return res; const r = n(await send(w, m)); if (r != 'failed' && r != 'skip') ok++; } if (ok && ok == d.all) await q(`insert into sent_marks(id,marked_by) values($1,'Sent automatically') on conflict do nothing`, [d.mark]); }
    if (w.error) await mark('wa', null);
  } catch (e) { if (e.db) throw e; await mark('wa', e.message); res.error = e.message; }
  return res;
}

/* ---- replies and delivery reports from WhatsApp ---- */
async function hook(req, w) {
  if (req.method == 'GET') { const p = new URL(req.url).searchParams; return p.get('hub.mode') == 'subscribe' && w.verify && p.get('hub.verify_token') == w.verify ? new Response(p.get('hub.challenge') || '') : J({ error: 'No' }, 403); }
  const raw = Buffer.from(await req.arrayBuffer()), sg = Buffer.from(req.headers.get('x-hub-signature-256') || ''), my = Buffer.from('sha256=' + createHmac('sha256', w.key.app_secret || randomBytes(16)).update(raw).digest('hex')); if (sg.length != my.length || !timingSafeEqual(sg, my)) return J({ error: 'No' }, 403);
  for (const e of JSON.parse(raw).entry || []) for (const c of e.changes || []) { const v = c.value || {}; if (v.metadata && v.metadata.phone_number_id != w.phone_id) continue;
    for (const s of v.statuses || []) await q(`update wa_messages set status=$2,error=coalesce($3,error) where wamid=$1 and (status<>'read' or $2='failed') and not (status='delivered' and $2='sent')`, [s.id, ['sent', 'delivered', 'read', 'failed'].includes(s.status) ? s.status : 'sent', s.errors?.[0] ? String(s.errors[0].error_data?.details || s.errors[0].title).slice(0, 300) : null]);
    for (const m of v.messages || []) {
      const ph = num(m.from), txt = String(m.text?.body || m.button?.text || m.interactive?.button_reply?.title || `(${m.type})`).slice(0, 1500), o = m.context?.id ? (await rows('select * from wa_messages where wamid=$1 and phone=$2', [m.context.id, ph]))[0] : null, g = (await rows(`select g.id,g.trip_id from guests g join trips t on t.id=g.trip_id where regexp_replace(g.phone,'\\D','','g')=$1 order by t.end_date desc limit 1`, [ph]))[0], s = (await rows(`select id from suppliers where regexp_replace(whatsapp,'\\D','','g')=$1 limit 1`, [ph]))[0];
      const [neu] = await q(`insert into wa_messages(id,dir,kind,trip_id,item_id,guest_id,supplier_id,phone,body,wamid,status) values($1,'in','reply',$2,$3,$4,$5,$6,$7,$8,'new') on conflict do nothing returning id`, ['in-' + sha(m.id).slice(0, 40), o?.trip_id || g?.trip_id || null, o?.item_id || null, o?.guest_id || (o ? null : g?.id) || null, o?.supplier_id || (o ? null : s?.id) || null, ph, txt, m.id]); if (!neu) continue;
      const up = txt.trim().toUpperCase().replace(/[.!]+$/, '');
      if (['STOP', 'UNSUBSCRIBE'].includes(up)) await q(`update guests set whatsapp_optout_at=now() where regexp_replace(phone,'\\D','','g')=$1`, [ph]); else if (up == 'START') await q(`update guests set whatsapp_optout_at=null,whatsapp_optin_at=now() where regexp_replace(phone,'\\D','','g')=$1`, [ph]);
      const st = { CONFIRM: 'confirmed', CONFIRMED: 'confirmed', 'RUNNING LATE': 'delayed', LATE: 'delayed', 'NEED TO CHANGE': 'issue', CHANGE: 'issue' }[up]; if (st && o?.kind == 'provider' && o.item_id && o.supplier_id) await q('update itinerary_items set provider_status=$3::provider_status,supplier_reply=$4 where id=$1 and supplier_id=$2', [o.item_id, o.supplier_id, st, 'WhatsApp: ' + txt]);
    } }
  return J({ ok: 1 });
}

/* ---- requests from the app ---- */
const pub = c => ({ on: !!(c.key.token), error: c.error || '', ok: c.ok_at || '' });
async function route(req) {
  const p = new URL(req.url).pathname.replace(/^\/auto(?=\/)/, ''), post = req.method == 'POST';
  if (p == '/tick') { if (!req.headers.get('x-neon-trigger-invocation-id')) bad('No', 401); const r = await tick(); if (r.sent || r.failed || r.flights || r.error) console.log('run', JSON.stringify(r)); return J(r); }
  if (p == '/hook') return hook(req, await conn('wa'));
  if (post && req.headers.get('x-365') != '1') bad('Not allowed', 403);
  const ck = /(?:^|;\s*)s365=([\w-]+)/.exec(req.headers.get('cookie') || ''), me = ck && (await rows(`select s.kind,s.ref,u.role,u.brand_id brand,u.full_name name from sessions s left join users u on s.kind='team' and u.id::text=s.ref where s.hash=$1 and s.expires_at>now() and (s.kind<>'team' or u.active)`, [sha(ck[1])]))[0]; if (!me) bad('Sign in first', 401);
  const b = post ? await req.json().catch(() => ({})) : {}, team = me.kind == 'team', op = me.role == 'operator', sc = op ? me.brand || '-' : null;
  if (p == '/feed') {
    if (me.kind == 'supplier') return J({ live: [] });
    const live = await rows(`select f.item_id id,f.state,f.eta,f.note,f.checked_at at from flight_live f join itinerary_items i on i.id=f.item_id join trips t on t.id=i.trip_id where i.item_date>=current_date-1 and ${team ? '($1::text is null or t.brand_id=$1)' : 't.id=(select trip_id from guests where id=$1)'}`, [team ? sc : me.ref]); if (!team) return J({ live: live.map(x => ({ ...x, note: /^Not seen/.test(x.note || '') ? null : x.note })) });
    const [w, f, a, M] = await Promise.all([conn('wa'), conn('fr24'), conn('auto'), rows(`select m.id,m.dir,m.kind,m.trip_id trip,m.item_id item,m.guest_id guest,m.supplier_id sup,m.phone,m.body,m.status,m.error,m.at from wa_messages m left join trips t on t.id=m.trip_id where m.at>now()-interval '30 days' and ($1::text is null or t.brand_id=$1) order by m.at desc limit 200`, [sc])]);
    return J({ live, msgs: M, wa: { ...pub(w), number: w.number || '', name: w.name || '' }, fr: pub(f), auto: { on: !!a.on, guests: !!a.guests, providers: !!a.providers, flights: !!a.flights } });
  }
  if (p == '/applink') { const g = me.kind == 'guest' && (await rows('select join_token t from guests where id=$1', [me.ref]))[0]; return J({ token: g ? g.t : '' }); }
  if (!team) bad('Not allowed', 403);
  const mine = async trip => op && !(await rows('select 1 from trips where id=$1 and brand_id=$2', [trip, sc]))[0] && bad('That belongs to another operator.', 403), need = async () => { const w = await conn('wa'); if (!w.key.token) bad('WhatsApp is not connected yet.'); return w; };
  const go = async f => { try { return await f(); } catch (e) { if (e.wa || e.name == 'TimeoutError') bad('WhatsApp said: ' + e.message); throw e; } };
  if (post && p == '/reply') { const w = await need(), l = (await rows(`select * from wa_messages where phone=$1 and dir='in' order by at desc limit 1`, [num(b.phone)]))[0], t = String(b.text || '').trim().slice(0, 1500); if (!l) bad('They have not written to you yet.'); await mine(l.trip_id); if (!t) bad('Write a message first.'); if (Date.now() - Date.parse(l.at) > 864e5) bad('WhatsApp only allows a free reply within 24 hours of their last message.'); const id = 'r-' + randomBytes(8).toString('hex'), r = await go(() => send(w, { id, kind: 'reply', trip: l.trip_id, guest: l.guest_id, sup: l.supplier_id, phone: l.phone, text: t })); if (r == 'failed') bad('WhatsApp could not send that.'); await q(`update wa_messages set status='seen' where phone=$1 and dir='in'`, [l.phone]); return J({ ok: 1 }); }
  if (post && p == '/seen') { const l = (await rows(`select trip_id from wa_messages where phone=$1 and dir='in' order by at desc limit 1`, [num(b.phone)]))[0]; await mine(l?.trip_id); await q(`update wa_messages set status='seen' where phone=$1 and dir='in'`, [num(b.phone)]); return J({ ok: 1 }); }
  if (post && p == '/bill') {
    const x = (await rows(`select b.*,g.full_name,g.phone,g.join_token,g.whatsapp_optin_at oi,g.whatsapp_optout_at oo,t.title from bills b join guests g on g.id=b.guest_id left join trips t on t.id=b.trip_id where b.id=$1`, [b.id]))[0]; if (!x) bad('Choose the client for this document first.'); await mine(x.trip_id); if (!x.phone || !x.oi || x.oo) bad('This client has not connected WhatsApp updates.'); if (!x.seq || x.status == 'Cancelled') bad('This document is not ready to send.');
    const w = await need(), r = await go(() => send(w, { id: `bill-${x.id}-${Math.floor(Date.now() / 6e4)}`, kind: 'bill', tpl: 't365_bill', trip: x.trip_id, guest: x.guest_id, phone: x.phone, tok: x.join_token, p: { name: short(x.full_name), kind: { quote: 'quotation' }[x.kind] || x.kind, number: { quote: 'QUO', invoice: 'INV', receipt: 'REC' }[x.kind] + '-' + String(x.seq).padStart(4, '0'), trip: x.title || 'your trip', amount: String(b.amount || '').slice(0, 40) } })); if (r == 'failed') bad((await rows('select error e from wa_messages where guest_id=$1 order by at desc limit 1', [x.guest_id]))[0]?.e || 'WhatsApp could not send that.');
    if (x.status == 'Draft') await q(`update bills set status='Sent' where id=$1`, [x.id]); return J({ ok: 1 });
  }
  if (me.role != 'admin') bad('Only an admin can do that.', 403);
  const put = (id, data, sec) => q(`insert into connections(id,data,secret) values($1,$2::jsonb,$3) on conflict(id) do update set data=connections.data||excluded.data,secret=coalesce(excluded.secret,connections.secret),error=null,updated_at=now()`, [id, JSON.stringify(data), sec ? seal(sec) : null]);
  if (post && p == '/connect') {
    const s = k => String(b[k] || '').trim();
    if (b.id == 'fr24') { if (s('token').length < 20) bad('Paste the whole Flightradar24 key.'); const c = { key: { token: s('token') } }; try { await fr(c, '/static/airports/VFA/light', {}); } catch (e) { if (e.fr) bad(e.message); throw e; } await put('fr24', { on: true }, c.key); await mark('fr24', null); return J({ ok: 1 }); }
    if (!/^\d{8,20}$/.test(s('phone_id')) || !/^\d{8,20}$/.test(s('waba_id'))) bad('The two ID numbers have only digits. Copy them from the WhatsApp API setup page.'); if (s('token').length < 40) bad('Paste the whole access token.'); if (!/^[a-f0-9]{32}$/i.test(s('app_secret'))) bad('The app secret has 32 letters and numbers.');
    const c = { phone_id: s('phone_id'), key: { token: s('token'), app_secret: s('app_secret') } }, n = await go(() => graph(c, c.phone_id + '?fields=display_phone_number,verified_name')), old = await conn('wa'); await go(() => graph(c, s('waba_id') + '/subscribed_apps', {}));
    await put('wa', { phone_id: c.phone_id, waba_id: s('waba_id'), number: n.display_phone_number, name: n.verified_name, verify: old.verify || randomBytes(16).toString('hex') }, c.key); await mark('wa', null); return J({ ok: 1, number: n.display_phone_number });
  }
  if (post && p == '/disconnect') { await q('delete from connections where id=$1', [b.id == 'fr24' ? 'fr24' : 'wa']); if (b.id != 'fr24') await put('auto', { on: false }); return J({ ok: 1 }); }
  if (post && p == '/switch') { const d = {}; for (const k of ['on', 'guests', 'providers', 'flights']) if (k in b) d[k] = !!b[k]; if (d.on) await need(); await put('auto', d); return J({ ok: 1 }); }
  if (p == '/setup') { let w = await conn('wa'); if (!w.verify) { await put('wa', { verify: randomBytes(16).toString('hex') }); w = await conn('wa'); } let L = []; if (w.key.token) L = (await go(() => graph(w, w.waba_id + '/message_templates?limit=200&fields=name,status,rejected_reason'))).data || []; return J({ hook: SITE + '/auto/hook', verify: w.verify, templates: Object.keys(T).map(n => { const x = L.find(l => l.name == n); return { name: n, text: say(n, T[n][1]), status: x?.status || 'NOT SENT', why: x?.rejected_reason && x.rejected_reason != 'NONE' ? x.rejected_reason : '' }; }) }); }
  if (post && p == '/templates') { const w = await need(), have = new Set(((await go(() => graph(w, w.waba_id + '/message_templates?limit=200&fields=name,status'))).data || []).map(x => x.name)); let n = 0; for (const k of Object.keys(T)) if (!have.has(k)) { await go(() => graph(w, w.waba_id + '/message_templates', tplBody(k))); n++; } return J({ ok: 1, n }); }
  if (post && p == '/test') { const w = await need(), S = await cfg(); if (!S.wa) bad('Add your concierge WhatsApp number in Settings first.'); const r = await go(() => send(w, { id: 'test-' + Date.now(), kind: 'test', tpl: 't365_flight', phone: S.wa, p: { agency: S.agency || '365 Travel', flight: 'TEST365', date: 'today', status: 'This is only a test from your 365 app' } })); if (r != 'sent') bad((await rows(`select error e from wa_messages where kind='test' order by at desc limit 1`))[0]?.e || 'It was not sent.'); return J({ ok: 1, to: num(S.wa).slice(-4) }); }
  return J({ error: 'Not found' }, 404);
}
export default { async fetch(req) { try { return await route(req); } catch (e) { if (!e.http) console.error(e.db || '', e.message); return J({ error: e.http ? e.message : 'Something went wrong. Please try again.' }, e.http || 500); } } };
