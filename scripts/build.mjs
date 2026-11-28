// Builds the public invitation page (docs/index.html) and encrypted organiser portal (docs/organiser.html).
//   node scripts/build.mjs            -> docs/index.html + docs/organiser.html (encrypted)
//   node scripts/build.mjs --preview  -> preview/public.html + preview/app.html (UNENCRYPTED, local testing)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, pbkdf2Sync, createCipheriv } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const preview = process.argv.includes('--preview');
const ITERATIONS = 600000;

const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'));
const syncFile = join(root, '.sync.json');
const syncConfig = existsSync(syncFile) ? JSON.parse(readFileSync(syncFile, 'utf8')) : (config.sync || { webAppUrl: '', token: '' });
const sheet = JSON.parse(readFileSync(join(root, 'data', 'sheet.json'), 'utf8'));

const clean = v => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const numVal = v => {
  const s = clean(v).replace(/[₹,\s]/g, '');
  const n = Number(s);
  return s && Number.isFinite(n) ? n : 0;
};
const DATE_RE = /(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{2,4})/;
const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
function parseDate(text) {
  const s = clean(text);
  const iso = ISO_RE.exec(s);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const m = DATE_RE.exec(s);
  if (!m) return '';
  let [, d, mo, y] = m;
  if (y.length === 2) y = '20' + y;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

// Exact normalized table schemas (must match Code.gs TABLES)
const TABLES = {
  guests:   { tab: 'Guests',   cols: ['id','name','count','age','gender','phone','idType','idDetails','side','relation','priority','onwardMode','onwardDate','from','berth','onwardPnr','returnMode','returnDate','returnTo','returnPnr','stay','room','notes'] },
  rooms:    { tab: 'Rooms',    cols: ['hotel','roomNo','roomType','floor','beds','checkIn','checkOut','elderFriendly','status','notes'] },
  events:   { tab: 'Events',   cols: ['type','date','time','nameEn','nameTa','location','detail','expected','panthiCapacity','coordinator','status','notes'] },
  vendors:  { tab: 'Vendors',  cols: ['category','name','contact','phone','quote','dueDate','status','notes'] },
  expenses: { tab: 'Expenses', cols: ['date','category','vendor','item','estimated','paid','paidBy','mode','notes'] },
  tasks:    { tab: 'Tasks',    cols: ['kind','timeline','category','item','quantity','source','owner','dueDate','priority','status','notes'] },
  notes:    { tab: 'Notes',    cols: ['date','author','category','title','message','pinned','status'] },
};

const NUM_COLS = new Set(['count','beds','expected','panthiCapacity','quote','estimated','paid']);
const BOOL_COLS = new Set(['elderFriendly','pinned']);
const DATE_COLS = new Set(['onwardDate','returnDate','checkIn','checkOut','date','dueDate']);

const tabMap = new Map((sheet.tabs || []).map(t => [t.title.toLowerCase(), t]));
const data = {};

for (const [key, cfg] of Object.entries(TABLES)) {
  const tab = tabMap.get(cfg.tab.toLowerCase());
  const rows = (tab?.rows || []).slice(1).map(r => (r || []).map(clean));
  data[key] = rows
    .filter(r => r.slice(0, cfg.cols.length).some(Boolean))
    .map((r, idx) => {
      const o = {};
      cfg.cols.forEach((c, i) => {
        const raw = r[i] || '';
        if (NUM_COLS.has(c)) o[c] = c === 'count' ? Math.max(1, numVal(raw) || 1) : numVal(raw);
        else if (BOOL_COLS.has(c)) o[c] = /^yes|true|1|y$/i.test(raw);
        else if (DATE_COLS.has(c) && key !== 'notes') o[c] = parseDate(raw) || raw;
        else o[c] = raw;
      });
      if (key === 'guests' && !o.id) o.id = 'G' + String(idx + 1).padStart(3, '0');
      if (key === 'events' && !o.type) o.type = 'Ceremony';
      if (key === 'tasks' && !o.kind) o.kind = 'Task';
      return o;
    });
}

const payload = {
  generatedAt: new Date().toISOString(),
  fetchedAt: sheet.fetchedAt,
  sheetTitle: sheet.title,
  config: {
    title: config.title,
    wedding: config.wedding,
    irctcAdvanceDays: config.irctcAdvanceDays,
    irctcOpenTime: config.irctcOpenTime,
    sync: syncConfig,
  },
  data,
};

const appTpl = readFileSync(join(root, 'src', 'app.html'), 'utf8');
const json = JSON.stringify(payload).replace(/</g, '\\u003c');
const appHtml = appTpl.replace('/*__DATA__*/null', () => json);

// Clean Public Guest Display Page — Ceremonies ONLY (zero Meals, zero guest names, zero private organiser data)
const publicTpl = readFileSync(join(root, 'src', 'public.html'), 'utf8');
const publicBase = {
  wedding: {
    blessing: config.wedding?.blessing,
    groom: config.wedding?.groom,
    groomParents: config.wedding?.groomParents,
    bride: config.wedding?.bride,
    brideParents: config.wedding?.brideParents,
    city: config.wedding?.city,
    date: config.wedding?.date,
    muhurthamTime: config.wedding?.muhurthamTime,
    venue: config.wedding?.venue,
    venueAddress: config.wedding?.venueAddress,
    venueMapsUrl: config.wedding?.venueMapsUrl,
  },
  events: data.events
    .filter(e => !/meal/i.test(e.type))
    .map(e => ({ date: e.date, time: e.time, nameEn: e.nameEn, nameTa: e.nameTa, location: e.location, notes: e.notes })),
};
const makePublicHtml = () => publicTpl.replace('/*__PUBLIC_DATA__*/null', () => JSON.stringify(publicBase).replace(/</g, '\\u003c'));

const peopleTotal = data.guests.reduce((s, g) => s + Number(g.count || 1), 0);
console.log(`Parsed ${data.guests.length} guest entries (${peopleTotal} people), ${data.rooms.length} rooms, ${data.events.length} events/meals, ${data.vendors.length} vendors, ${data.expenses.length} expenses, ${data.tasks.length} tasks/supplies, ${data.notes.length} notes.`);

if (preview) {
  mkdirSync(join(root, 'preview'), { recursive: true });
  writeFileSync(join(root, 'preview', 'public.html'), makePublicHtml());
  writeFileSync(join(root, 'preview', 'app.html'), appHtml);
  console.log('Wrote preview/public.html and preview/app.html (UNENCRYPTED - do not publish)');
  process.exit(0);
}

// ---------- encryption (AES-256-GCM, key from PBKDF2-SHA256) ----------
let password = process.env.WEDDING_PASSWORD;
if (!password && existsSync(join(root, '.secret'))) password = readFileSync(join(root, '.secret'), 'utf8').split(/\r?\n/)[0].trim();
if (!password) { console.error('No password. Create a `.secret` file with your passphrase on the first line.'); process.exit(1); }
if (password.length < 12) { console.error('Password too short - use at least 12 characters.'); process.exit(1); }

const saltFile = join(root, '.salt');
let salt;
if (existsSync(saltFile)) salt = Buffer.from(readFileSync(saltFile, 'utf8').trim(), 'base64');
if (!salt || salt.length !== 16) { salt = randomBytes(16); writeFileSync(saltFile, salt.toString('base64')); }
const iv = randomBytes(12);
const key = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
const cipher = createCipheriv('aes-256-gcm', key, iv);
const ct = Buffer.concat([cipher.update(appHtml, 'utf8'), cipher.final(), cipher.getAuthTag()]);

const lockTpl = readFileSync(join(root, 'src', 'lock.html'), 'utf8');
const lockHtml = lockTpl
  .replace('__SALT__', salt.toString('base64'))
  .replace('__IV__', iv.toString('base64'))
  .replace('__ITER__', String(ITERATIONS))
  .replace('__CT__', ct.toString('base64'));

mkdirSync(join(root, 'docs'), { recursive: true });
writeFileSync(join(root, 'docs', 'index.html'), makePublicHtml());
writeFileSync(join(root, 'docs', 'organiser.html'), lockHtml);
writeFileSync(join(root, 'docs', 'robots.txt'), 'User-agent: *\nDisallow: /organiser.html\n');
writeFileSync(join(root, 'docs', '.nojekyll'), '');
console.log(`Wrote docs/index.html (public guest page) and docs/organiser.html (encrypted, ${(ct.length / 1024).toFixed(1)} KB)`);
