import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import express from 'express';
import pg from 'pg';
import QRCode from 'qrcode';
import pino from 'pino';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers,
} from '@whiskeysockets/baileys';

const SECRET = process.env.WA_SERVICE_SECRET;
if (!SECRET || !process.env.LOCAL_DATABASE_URL) { console.error('WA_SERVICE_SECRET and LOCAL_DATABASE_URL are required'); process.exit(1); }
const ROOT = path.resolve(process.env.WA_SESSION_DIR || '.wa_sessions');
const pool = new pg.Pool({
  connectionString: process.env.LOCAL_DATABASE_URL,
  ssl: /supabase|neon\.tech/.test(process.env.LOCAL_DATABASE_URL) ? { rejectUnauthorized: false } : false,
});
const sessions = new Map(); // companyId -> { sock, status, qr, phone }
const dirFor = (c) => path.join(ROOT, c);

await pool.query(`
CREATE TABLE IF NOT EXISTS wa_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL, jid text NOT NULL, phone text, name text,
  driver_id uuid, assigned_to uuid, status text NOT NULL DEFAULT 'open',
  unread_count integer NOT NULL DEFAULT 0, last_message text DEFAULT '',
  last_message_at timestamptz NOT NULL DEFAULT now(), last_direction text DEFAULT 'in',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id, jid));
CREATE TABLE IF NOT EXISTS wa_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL, conversation_id uuid NOT NULL, wa_message_id text NOT NULL,
  direction text NOT NULL, type text NOT NULL DEFAULT 'text', body text DEFAULT '',
  sent_by uuid, sent_by_name text, ts timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, wa_message_id));
CREATE INDEX IF NOT EXISTS wa_conv_company_last ON wa_conversations (company_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS wa_msg_conv_ts ON wa_messages (conversation_id, ts);`);

const status = (c) => {
  const s = sessions.get(c);
  return { status: s?.status || 'disconnected', qr: s?.status === 'qr' ? s.qr : null, phone: s?.phone || null };
};

const extract = (m) => {
  const msg = m.message; if (!msg) return null;
  const i = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
  if (i.conversation) return { type: 'text', body: i.conversation };
  if (i.extendedTextMessage) return { type: 'text', body: i.extendedTextMessage.text || '' };
  if (i.imageMessage) return { type: 'image', body: i.imageMessage.caption || '' };
  if (i.videoMessage) return { type: 'video', body: i.videoMessage.caption || '' };
  if (i.audioMessage) return { type: 'audio', body: '' };
  if (i.documentMessage) return { type: 'document', body: i.documentMessage.fileName || '' };
  if (i.stickerMessage) return { type: 'sticker', body: '' };
  if (i.locationMessage) return { type: 'location', body: '' };
  return null;
};

async function save(companyId, jid, { waId, direction, type, body, pushName, sentBy, sentByName, ts }) {
  const phone = jid.split('@')[0];
  let conv = (await pool.query('SELECT * FROM wa_conversations WHERE company_id=$1 AND jid=$2', [companyId, jid])).rows[0];
  if (!conv) {
    const tail = phone.replace(/\D/g, '').slice(-10);
    let driver = null;
    if (tail.length === 10) {
      driver = (await pool.query(
        `SELECT id, "firstName" || ' ' || "lastName" AS name FROM drivers
         WHERE company_id=$1 AND (right(regexp_replace("phoneNumber",'\\D','','g'),10)=$2) LIMIT 1`,
        [companyId, tail]).catch(() => ({ rows: [] }))).rows[0];
    }
    conv = (await pool.query(
      `INSERT INTO wa_conversations (company_id,jid,phone,name,driver_id) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id,jid) DO UPDATE SET jid=EXCLUDED.jid RETURNING *`,
      [companyId, jid, phone, driver?.name || pushName || phone, driver?.id || null])).rows[0];
  }
  const ins = await pool.query(
    `INSERT INTO wa_messages (company_id,conversation_id,wa_message_id,direction,type,body,sent_by,sent_by_name,ts)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
    [companyId, conv.id, waId, direction, type, body, sentBy || null, sentByName || null, ts || new Date()]);
  if (!ins.rowCount) return;
  await pool.query(
    `UPDATE wa_conversations SET last_message=$2, last_message_at=$3, last_direction=$4,
       unread_count = unread_count + $5, status = CASE WHEN $4='in' THEN 'open' ELSE status END,
       name = CASE WHEN driver_id IS NULL AND name = phone AND $6::text IS NOT NULL THEN $6 ELSE name END
     WHERE id=$1`,
    [conv.id, (body || `[${type}]`).slice(0, 200), ts || new Date(), direction, direction === 'in' ? 1 : 0, pushName || null]);
}

async function start(companyId, { fresh = false } = {}) {
  const cur = sessions.get(companyId);
  if (cur && ['connected', 'qr', 'connecting'].includes(cur.status)) return status(companyId);
  if (fresh) fs.rmSync(dirFor(companyId), { recursive: true, force: true });
  fs.mkdirSync(dirFor(companyId), { recursive: true });
  const s = { status: 'connecting', qr: null, phone: null };
  sessions.set(companyId, s);
  const { state, saveCreds } = await useMultiFileAuthState(dirFor(companyId));
  const { version } = await fetchLatestBaileysVersion().catch(() => ({}));
  const sock = makeWASocket({ version, auth: state, browser: Browsers.appropriate('FleetHQ'),
    logger: pino({ level: 'silent' }), syncFullHistory: false, markOnlineOnConnect: false });
  s.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) { s.status = 'qr'; s.qr = await QRCode.toDataURL(qr, { margin: 1, width: 280 }); }
    if (connection === 'open') { s.status = 'connected'; s.qr = null; s.phone = sock.user?.id?.split(':')[0]?.split('@')[0] || null; }
    if (connection === 'close') {
      sessions.delete(companyId);
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) {
        fs.rmSync(dirFor(companyId), { recursive: true, force: true });
      } else setTimeout(() => start(companyId).catch(console.error), 3000);
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const m of messages) {
      try {
        const jid = m.key.remoteJid;
        if (!jid || jid === 'status@broadcast' || jid.endsWith('@g.us') || jid.endsWith('@newsletter')) continue;
        const c = extract(m); if (!c) continue;
        await save(companyId, jid, { waId: m.key.id, direction: m.key.fromMe ? 'out' : 'in', ...c,
          pushName: m.pushName, ts: m.messageTimestamp ? new Date(Number(m.messageTimestamp) * 1000) : new Date() });
      } catch (e) { console.error('save failed', e.message); }
    }
  });
  return status(companyId);
}

const app = express();
app.use(express.json());
app.use((req, res, next) => (req.headers['x-service-secret'] === SECRET ? next() : res.status(401).json({ error: 'Unauthorized' })));
const ready = (c) => { const s = sessions.get(c); if (s?.status !== 'connected') throw Object.assign(new Error('WhatsApp is not connected'), { code: 409 }); return s.sock; };
const h = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.code || 500).json({ error: e.message }));

app.get('/status/:c', (req, res) => res.json(status(req.params.c)));
app.post('/connect/:c', h(async (req, res) => res.json(await start(req.params.c, { fresh: !!req.body?.fresh }))));
app.post('/disconnect/:c', h(async (req, res) => {
  try { await sessions.get(req.params.c)?.sock?.logout(); } catch {}
  sessions.delete(req.params.c);
  fs.rmSync(dirFor(req.params.c), { recursive: true, force: true });
  res.json({ status: 'disconnected' });
}));
app.post('/check', h(async (req, res) => {
  const [r] = (await ready(req.body.companyId).onWhatsApp(String(req.body.phone))) || [];
  res.json({ jid: r?.exists ? r.jid : null });
}));
app.post('/send', h(async (req, res) => {
  const { companyId, jid, text, userId, userName } = req.body;
  const sent = await ready(companyId).sendMessage(jid, { text });
  await save(companyId, jid, { waId: sent.key.id, direction: 'out', type: 'text', body: text, sentBy: userId, sentByName: userName });
  res.json({ ok: true });
}));

for (const c of fs.existsSync(ROOT) ? fs.readdirSync(ROOT) : []) {
  if (fs.existsSync(path.join(ROOT, c, 'creds.json'))) start(c).catch(console.error);
}
app.listen(process.env.PORT || 4100, () => console.log('FleetHQ WhatsApp service up'));
