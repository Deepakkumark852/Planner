// Builds the password-locked site.
//   node scripts/build.mjs            -> docs/index.html (encrypted, safe to publish)
//   node scripts/build.mjs --preview  -> preview/app.html (UNENCRYPTED, local testing only, git-ignored)
// Password comes from the WEDDING_PASSWORD env var, or the first line of the `.secret` file.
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

// ---------- helpers ----------
const clean = v => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const isNum = v => /^\d+$/.test(clean(v));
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
  if (!m) return null;
  let [, d, mo, y] = m;
  if (y.length === 2) y = '20' + y;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const COLS = [
  ['idDetails', /id\s*proof\s*details|id\s*(no|number|details)/i],
  ['idType', /id\s*proof|^id$/i],
  ['sl', /^s\.?\s*l\.?\s*(no)?\.?$|^s\.?\s*no\.?$|serial/i],
  ['name', /name/i],
  ['age', /^age/i],
  ['count', /count|pax|members|persons/i],
  ['gender', /gender|sex/i],
  ['berth', /berth/i],
  ['phone', /phone|mobile|contact/i],
  ['pickup', /pick\s*up|boarding/i],
  ['mode', /^mode$/i],
  ['date', /^date$/i],
  ['from', /^from$/i],
  ['to', /^to$/i],
  ['pnr', /pnr|seat/i],
  ['vehicle', /train|vehicle/i],
  ['side', /^side$|bride.*groom/i],
  ['relation', /relation|relationship/i],
  ['priority', /priority|vip|tier/i],
  ['stay', /^stay$|accommodation/i],
  ['room', /^room$/i],
  ['notes', /note|remark/i],
];

function mapHeader(row) {
  const map = {};
  row.forEach((cell, i) => {
    const c = clean(cell);
    if (!c) return;
    for (const [key, re] of COLS) {
      if (re.test(c) && map[key] === undefined) { map[key] = i; break; }
    }
  });
  return map;
}

function normMode(m, fallback = 'road') {
  const s = clean(m).toLowerCase();
  if (/train/.test(s)) return 'train';
  if (/van|tempo/.test(s)) return 'van';
  if (/bus/.test(s)) return 'bus';
  if (/car|cab/.test(s)) return 'car';
  if (/flight|air/.test(s)) return 'flight';
  if (/own|self|alone/.test(s)) return 'own';
  if (/local|madurai/.test(s)) return 'local';
  return fallback === 'mixed' ? 'own' : fallback;
}

function parseTripTab(tab, tcfg) {
  const rows = tab.rows.map(r => (r || []).map(clean));
  let headerIdx = rows.findIndex(r => r.some(c => /name/i.test(c)) && r.filter(Boolean).length >= 2);
  const map = headerIdx >= 0 ? mapHeader(rows[headerIdx]) : { sl: 0, name: 1, age: 2 };
  const headers = headerIdx >= 0 ? rows[headerIdx] : [];
  let title = '';
  let currentDate = tcfg.date || null;
  const groups = new Map();
  const warnings = [];
  let lastSl = null;

  rows.forEach((r, i) => {
    if (i === headerIdx) return;
    const filled = r.filter(Boolean);
    if (!filled.length) return;
    const name = map.name !== undefined ? r[map.name] : '';
    const sl = map.sl !== undefined ? r[map.sl] : '';
    const isPerson = name && (isNum(sl) || map.sl === undefined || tcfg.mode === 'mixed') && !(filled.length === 1 && !isNum(r[0]));
    if (!isPerson) {
      const d = parseDate(filled.join(' '));
      if (d && !tcfg.date) currentDate = d;
      else if (!title) title = filled[0];
      return;
    }
    if (isNum(sl)) {
      const n = Number(sl);
      if (lastSl !== null && n > lastSl + 1) warnings.push({ type: 'slGap', tab: tab.title, from: lastSl, to: n });
      lastSl = n;
    }
    let count = 1;
    if (map.count !== undefined && isNum(r[map.count])) count = Number(r[map.count]);
    else { const m = /\+\s*(\d+)/.exec(name); if (m) count = 1 + Number(m[1]); }
    const get = k => (map[k] !== undefined ? r[map[k]] || '' : '');
    const rowDate = get('date') ? (parseDate(get('date')) || currentDate) : currentDate;
    const rowMode = get('mode') ? normMode(get('mode'), tcfg.mode) : normMode(tcfg.mode);
    const rowFrom = get('from') || tcfg.from || '';
    const rowTo = get('to') || tcfg.to || '';

    const person = {
      sl, name, count,
      age: get('age'), gender: get('gender'), berth: get('berth'),
      idType: get('idType'), idDetails: get('idDetails'),
      phone: get('phone'), pickup: get('pickup'),
      vehicle: get('vehicle'), pnr: get('pnr'),
      side: get('side'), relation: get('relation'), priority: get('priority'),
      stay: get('stay'), room: get('room'),
      notes: get('notes'),
      companions: /\+\s*\d+/.test(name),
    };
    const key = `${rowMode}|${rowDate || 'undated'}|${rowFrom}|${rowTo}`;
    if (!groups.has(key)) groups.set(key, { mode: rowMode, date: rowDate, from: rowFrom, to: rowTo, people: [] });
    groups.get(key).people.push(person);
  });

  return {
    title, headers, warnings,
    trips: [...groups.entries()].map(([key, g]) => ({
      id: `${tab.title}|${key}`,
      tab: tab.title,
      title,
      mode: g.mode,
      direction: tcfg.direction || 'onward',
      from: g.from, to: g.to,
      date: g.date,
      fields: Object.keys(map),
      people: g.people,
    })),
  };
}

// Generic structured table parser (first non-empty row = headers)
function parseTable(tab) {
  const rows = (tab.rows || []).map(r => (r || []).map(clean)).filter(r => r.some(Boolean));
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.toLowerCase());
  return rows.slice(1).map(r => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = r[i] || ''; });
    obj._raw = r;
    return obj;
  });
}

const pick = (row, ...patterns) => {
  for (const [k, v] of Object.entries(row)) {
    if (k === '_raw') continue;
    if (patterns.some(p => p.test(k)) && v) return v;
  }
  return '';
};

const trips = [];
const warnings = [];
const otherTabs = [];
const modules = {
  events: [],
  rooms: [],
  vendors: [],
  budget: [],
  checklist: [],
  catering: [],
  supplies: [],
  notes: [],
};

for (const tab of sheet.tabs) {
  const tcfg = config.tabs?.[tab.title];
  if (tcfg) {
    const res = parseTripTab(tab, tcfg);
    trips.push(...res.trips);
    warnings.push(...res.warnings);
    continue;
  }
  const lower = tab.title.toLowerCase();
  if (lower === 'events') {
    modules.events = parseTable(tab).map(r => ({
      date: parseDate(pick(r, /^date/)) || pick(r, /^date/),
      time: pick(r, /time/),
      nameEn: pick(r, /event.*english/, /^event$/, /^name$/),
      nameTa: pick(r, /event.*tamil/, /tamil/),
      location: pick(r, /location|venue|hall/),
      dressCode: pick(r, /dress/),
      coordinator: pick(r, /coordinator|owner|lead/),
      status: pick(r, /status/) || 'Planned',
      notes: pick(r, /note|remark/),
    }));
  } else if (lower === 'rooms') {
    modules.rooms = parseTable(tab).map(r => ({
      hotel: pick(r, /hotel|lodge|property/),
      roomNo: pick(r, /room\s*no|number/),
      roomType: pick(r, /type/),
      floor: pick(r, /floor|lift/),
      beds: numVal(pick(r, /bed/)) || 0,
      assignedTo: pick(r, /assigned|family|guest\s*name/),
      guestsCount: numVal(pick(r, /guests?\s*count|count|pax/)) || 0,
      checkIn: parseDate(pick(r, /check.?in/)) || pick(r, /check.?in/),
      checkOut: parseDate(pick(r, /check.?out/)) || pick(r, /check.?out/),
      elderFriendly: /yes|true|1|y/i.test(pick(r, /elder/)),
      status: pick(r, /status/) || 'To Book',
      notes: pick(r, /contact|note|phone/),
    }));
  } else if (lower === 'vendors') {
    modules.vendors = parseTable(tab).map(r => {
      const quote = numVal(pick(r, /quote|total|amount/));
      const advance = numVal(pick(r, /advance|paid/));
      const balRaw = pick(r, /balance/);
      const balance = balRaw ? numVal(balRaw) : Math.max(0, quote - advance);
      return {
        category: pick(r, /category/) || 'Other',
        name: pick(r, /vendor\s*name/, /^vendor$/, /^name$/),
        contact: pick(r, /contact/),
        phone: pick(r, /phone|mobile/),
        quote, advance, balance,
        dueDate: parseDate(pick(r, /due/)) || pick(r, /due/),
        status: pick(r, /status/) || 'Shortlisted',
        notes: pick(r, /note|remark/),
      };
    });
  } else if (lower === 'budget') {
    modules.budget = parseTable(tab).map(r => ({
      category: pick(r, /category/) || 'Misc',
      item: pick(r, /item|desc/),
      estimated: numVal(pick(r, /est/)),
      actual: numVal(pick(r, /actual/)),
      paid: numVal(pick(r, /^paid\b|paid\s*\(/)),
      paidBy: pick(r, /paid\s*by/),
      mode: pick(r, /mode/),
      date: parseDate(pick(r, /date/)) || pick(r, /date/),
      notes: pick(r, /note|remark/),
    }));
  } else if (lower === 'checklist') {
    modules.checklist = parseTable(tab).map(r => ({
      timeline: pick(r, /timeline|when|stage/) || 'General',
      area: pick(r, /area|category/) || 'General',
      task: pick(r, /task|item|action/),
      owner: pick(r, /owner|assigned/),
      dueDate: parseDate(pick(r, /due|date/)) || pick(r, /due|date/),
      priority: pick(r, /priority/) || 'Medium',
      status: pick(r, /status/) || 'Pending',
      notes: pick(r, /note|remark/),
    }));
  } else if (lower === 'catering') {
    modules.catering = parseTable(tab).map(r => ({
      date: parseDate(pick(r, /date/)) || pick(r, /date/),
      meal: pick(r, /meal|session/),
      time: pick(r, /time/),
      expected: numVal(pick(r, /expected|guests|count/)),
      panthiCapacity: numVal(pick(r, /panthi|capacity|batch/)),
      menu: pick(r, /menu/),
      dietary: pick(r, /dietary|elder|special/),
      coordinator: pick(r, /coordinator|owner/),
      status: pick(r, /status/) || 'Planned',
    }));
  } else if (lower === 'supplies') {
    modules.supplies = parseTable(tab).map(r => ({
      category: pick(r, /category/) || 'General',
      item: pick(r, /item|name/),
      quantity: pick(r, /qty|quantity/),
      bringFrom: pick(r, /bring|source|from/) || 'Chennai',
      assignedTo: pick(r, /assigned|owner/),
      status: pick(r, /status/) || 'To Buy',
      notes: pick(r, /note|remark/),
    }));
  } else if (lower === 'notes') {
    modules.notes = parseTable(tab).map(r => ({
      date: pick(r, /date|time/),
      author: pick(r, /author|by|from/) || 'Organiser',
      category: pick(r, /category/) || 'General',
      title: pick(r, /title|subject/),
      message: pick(r, /message|body|detail|note/),
      pinned: /yes|true|1|y/i.test(pick(r, /pin/)),
      status: pick(r, /status/) || 'Open',
    }));
  } else {
    otherTabs.push({ title: tab.title, rows: tab.rows.map(r => (r || []).map(clean)) });
  }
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
  trips, warnings, modules, otherTabs,
};

const appTpl = readFileSync(join(root, 'src', 'app.html'), 'utf8');
const json = JSON.stringify(payload).replace(/</g, '\\u003c');
const appHtml = appTpl.replace('/*__DATA__*/null', () => json);

// Build clean Public Guest Display Page (contains ONLY public wedding & ceremony info — zero guest list or private organiser data)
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
  events: modules.events.map(e => ({ date: e.date, time: e.time, nameEn: e.nameEn, nameTa: e.nameTa, location: e.location, notes: e.notes })),
};
const makePublicHtml = () => {
  const pubJson = JSON.stringify(publicBase).replace(/</g, '\\u003c');
  return publicTpl.replace('/*__PUBLIC_DATA__*/null', () => pubJson);
};

const peopleTotal = trips.reduce((s, t) => s + t.people.reduce((a, p) => a + p.count, 0), 0);
console.log(`Parsed ${trips.length} trips (${peopleTotal} people), ${modules.events.length} events, ${modules.rooms.length} rooms, ${modules.vendors.length} vendors, ${modules.budget.length} budget items, ${modules.checklist.length} tasks, ${modules.catering.length} meals, ${modules.supplies.length} supplies.`);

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
if (password.length < 12) { console.error('Password too short - use at least 12 characters (a 4-word phrase is ideal).'); process.exit(1); }

// Keep the salt stable across rebuilds so "Remember on this device" keeps working after data refreshes.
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
