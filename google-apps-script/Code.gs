/**
 * Two-way Google Sheets Sync Web App for the Wedding Organiser Portal.
 * Security: Uses POST-only requests signed with SHA-256(SYNC_SECRET + ":" + timestamp)
 * valid for 5 minutes — the raw secret token is NEVER sent in URLs or request bodies.
 * Syncs BOTH planning tabs (Events, Rooms, Catering, Supplies, Vendors, Budget, Checklist, Notes)
 * AND live travel/guest tabs (Train, Bus, Hosur, Return)!
 *
 * SETUP / UPDATE:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this entire file and set SYNC_SECRET below to match wedding/.sync.json ("token").
 * 3. Updating an existing deployment (keeps the SAME URL):
 *      Deploy -> Manage deployments -> pencil icon (Edit) -> Version: New version -> Deploy.
 */

const SYNC_SECRET = 'CHANGE_ME_TO_A_RANDOM_SECRET';

const MODULE_TABS = {
  events:    { tab: 'Events',    cols: ['date','time','nameEn','nameTa','location','dressCode','coordinator','status','notes'] },
  rooms:     { tab: 'Rooms',     cols: ['hotel','roomNo','roomType','floor','beds','assignedTo','guestsCount','checkIn','checkOut','elderFriendly','status','notes'] },
  catering:  { tab: 'Catering',  cols: ['date','meal','time','expected','panthiCapacity','menu','dietary','coordinator','status'] },
  supplies:  { tab: 'Supplies',  cols: ['category','item','quantity','bringFrom','assignedTo','status','notes'] },
  vendors:   { tab: 'Vendors',   cols: ['category','name','contact','phone','quote','advance','balance','dueDate','status','notes'] },
  budget:    { tab: 'Budget',    cols: ['category','item','estimated','actual','paid','paidBy','mode','date','notes'] },
  checklist: { tab: 'Checklist', cols: ['timeline','area','task','owner','dueDate','priority','status','notes'] },
  notes:     { tab: 'Notes',     cols: ['date','author','category','title','message','pinned','status'] },
};

const TRIP_TABS = [
  { title: 'Train',  mode: 'train', direction: 'onward', from: 'Chennai', to: 'Madurai', date: null },
  { title: 'Bus',    mode: 'van',   direction: 'onward', from: 'Chennai', to: 'Madurai', date: null },
  { title: 'Hosur',  mode: 'road',  direction: 'onward', from: 'Hosur',   to: 'Madurai', date: '2027-01-30' },
  { title: 'Local',  mode: 'mixed', direction: 'onward', from: 'Madurai', to: 'Madurai', date: null },
  { title: 'Return', mode: 'mixed', direction: 'return', from: 'Madurai', to: 'Chennai', date: null },
];

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sha256Hex(str) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + ((b < 0 ? b + 256 : b)).toString(16)).slice(-2)).join('');
}

function verifySigned(ts, sig) {
  if (!SYNC_SECRET || SYNC_SECRET === 'CHANGE_ME_TO_A_RANDOM_SECRET') return false;
  const numTs = Number(ts);
  if (!numTs || Math.abs(Date.now() - numTs) > 5 * 60 * 1000) return false;
  return String(sig || '').toLowerCase() === sha256Hex(SYNC_SECRET + ':' + numTs);
}

function logAudit(ss, action, detail) {
  let sh = ss.getSheetByName('AuditLog');
  if (!sh) {
    sh = ss.insertSheet('AuditLog');
    sh.appendRow(['Timestamp (IST)', 'Action', 'Detail']);
    sh.setFrozenRows(1);
  }
  const ts = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss');
  sh.appendRow([ts, action, detail]);
}

function doGet() {
  return jsonOut({ ok: false, error: 'Use signed POST requests only' });
}

function readAllModules(ss) {
  const out = {};
  for (const [key, cfg] of Object.entries(MODULE_TABS)) {
    const sh = ss.getSheetByName(cfg.tab);
    if (!sh || sh.getLastRow() < 2) { out[key] = []; continue; }
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, cfg.cols.length).getDisplayValues();
    out[key] = vals
      .filter(r => r.some(c => String(c || '').trim() !== ''))
      .map(r => {
        const o = {};
        cfg.cols.forEach((c, i) => {
          let v = String(r[i] || '').trim();
          if (['beds','guestsCount','expected','panthiCapacity','quote','advance','balance','estimated','actual','paid'].includes(c)) {
            v = Number(v.replace(/[₹,\s]/g, '')) || 0;
          } else if (c === 'elderFriendly' || c === 'pinned') {
            v = /^yes|true|1$/i.test(v);
          }
          o[c] = v;
        });
        return o;
      });
  }
  return out;
}

function readAllTrips(ss) {
  const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const isNum = v => /^\d+$/.test(clean(v));
  const DATE_RE = /(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{2,4})/;
  const ISO_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
  const parseDate = text => {
    const s = clean(text);
    const iso = ISO_RE.exec(s);
    if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    const m = DATE_RE.exec(s);
    if (!m) return null;
    let y = m[3]; if (y.length === 2) y = '20' + y;
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  };
  const normMode = (m, fb) => {
    const s = clean(m).toLowerCase();
    if (/train/.test(s)) return 'train';
    if (/van|tempo/.test(s)) return 'van';
    if (/bus/.test(s)) return 'bus';
    if (/car|cab/.test(s)) return 'car';
    if (/flight|air/.test(s)) return 'flight';
    if (/own|self|alone/.test(s)) return 'own';
    if (/local|madurai/.test(s)) return 'local';
    return fb === 'mixed' ? 'own' : fb;
  };
  const COLS = [
    ['idDetails', /id\s*proof\s*details|id\s*(no|number|details)/i],
    ['idType', /id\s*proof|^id$/i],
    ['sl', /^s\.?\s*l\.?\s*(no)?\.?$|^s\.?\s*no\.?$|serial/i],
    ['name', /name/i], ['age', /^age/i], ['count', /count|pax|members|persons/i],
    ['gender', /gender|sex/i], ['berth', /berth/i], ['phone', /phone|mobile|contact/i],
    ['pickup', /pick\s*up|boarding/i], ['mode', /^mode$/i], ['date', /^date$/i],
    ['from', /^from$/i], ['to', /^to$/i], ['pnr', /pnr|seat/i], ['vehicle', /train|vehicle/i],
    ['side', /^side$|bride.*groom/i], ['relation', /relation|relationship/i],
    ['priority', /priority|vip|tier/i], ['stay', /^stay$|accommodation/i], ['room', /^room$/i],
    ['notes', /note|remark/i],
  ];

  const trips = [];
  for (const tcfg of TRIP_TABS) {
    const sh = ss.getSheetByName(tcfg.title);
    if (!sh || sh.getLastRow() < 1) continue;
    const rows = sh.getDataRange().getDisplayValues().map(r => r.map(clean));
    const headerIdx = rows.findIndex(r => r.some(c => /name/i.test(c)) && r.filter(Boolean).length >= 2);
    const map = {};
    if (headerIdx >= 0) {
      rows[headerIdx].forEach((cell, i) => {
        if (!cell) return;
        for (const [k, re] of COLS) { if (re.test(cell) && map[k] === undefined) { map[k] = i; break; } }
      });
    } else {
      map.sl = 0; map.name = 1; map.age = 2;
    }
    let currentDate = tcfg.date || null;
    const groups = {};
    const groupOrder = [];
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
        return;
      }
      let count = 1;
      if (map.count !== undefined && isNum(r[map.count])) count = Number(r[map.count]);
      else { const cm = /\+\s*(\d+)/.exec(name); if (cm) count = 1 + Number(cm[1]); }
      const get = k => (map[k] !== undefined ? r[map[k]] || '' : '');
      const rowDate = get('date') ? (parseDate(get('date')) || currentDate) : currentDate;
      const rowMode = get('mode') ? normMode(get('mode'), tcfg.mode) : normMode(tcfg.mode, 'road');
      const rowFrom = get('from') || tcfg.from || '';
      const rowTo = get('to') || tcfg.to || '';
      const key = `${rowMode}|${rowDate || 'undated'}|${rowFrom}|${rowTo}`;
      if (!groups[key]) { groups[key] = { mode: rowMode, date: rowDate, from: rowFrom, to: rowTo, people: [] }; groupOrder.push(key); }
      groups[key].people.push({
        sl, name, count,
        age: get('age'), gender: get('gender'), berth: get('berth'),
        idType: get('idType'), idDetails: get('idDetails'),
        phone: get('phone'), pickup: get('pickup'),
        vehicle: get('vehicle'), pnr: get('pnr'),
        side: get('side'), relation: get('relation'), priority: get('priority'),
        stay: get('stay'), room: get('room'),
        notes: get('notes'), companions: /\+\s*\d+/.test(name),
      });
    });
    for (const key of groupOrder) {
      const g = groups[key];
      trips.push({
        id: `${tcfg.title}|${key}`, tab: tcfg.title, title: tcfg.title,
        mode: g.mode, direction: tcfg.direction, from: g.from, to: g.to, date: g.date,
        fields: Object.keys(map), people: g.people,
      });
    }
  }
  return trips;
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!verifySigned(body.ts, body.sig)) {
      return jsonOut({ ok: false, error: 'Unauthorized (signature mismatch or clock skew)' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // Pull ALL tabs (planning modules + live Train/Bus/Hosur/Return trips)
    if (body.action === 'pull') {
      return jsonOut({
        ok: true,
        syncedAt: new Date().toISOString(),
        modules: readAllModules(ss),
        trips: readAllTrips(ss),
      });
    }

    const mod = body.module;

    // Sync any of the 8 structured planning tabs
    if (MODULE_TABS[mod]) {
      const cfg = MODULE_TABS[mod];
      const sh = ss.getSheetByName(cfg.tab);
      if (!sh) return jsonOut({ ok: false, error: 'Missing tab: ' + cfg.tab });
      const rows = (body.items || []).map(item =>
        cfg.cols.map(c => {
          const v = item[c];
          if (typeof v === 'boolean') return v ? 'Yes' : 'No';
          return v == null ? '' : v;
        })
      );
      if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, cfg.cols.length).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, cfg.cols.length).setValues(rows);
      logAudit(ss, 'SYNC_' + cfg.tab.toUpperCase(), `${rows.length} row(s) updated from web UI`);
      return jsonOut({ ok: true, tab: cfg.tab, count: rows.length, syncedAt: new Date().toISOString() });
    }

    // Sync Return tab
    if (mod === 'return') {
      const sh = ss.getSheetByName('Return');
      if (!sh) return jsonOut({ ok: false, error: 'Missing tab: Return' });
      const cols = ['sl','name','count','mode','date','from','to','age','gender','vehicle','pnr','notes','side','relation','priority'];
      const rows = (body.items || []).map((item, i) => cols.map(c => c === 'sl' ? (item.sl || i + 1) : (item[c] ?? '')));
      if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, cols.length).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, cols.length).setValues(rows);
      logAudit(ss, 'SYNC_RETURN', `${rows.length} return passenger(s) updated`);
      return jsonOut({ ok: true, tab: 'Return', count: rows.length, syncedAt: new Date().toISOString() });
    }

    // Helper to delete a guest row from a travel tab by name
    function deleteGuestRow(tabName, name) {
      const sh = ss.getSheetByName(tabName);
      if (!sh) return false;
      const data = sh.getDataRange().getDisplayValues();
      const headerRowIdx = data.findIndex(r => r.some(c => /name/i.test(c)) && r.filter(Boolean).length >= 2);
      const startIdx = headerRowIdx >= 0 ? headerRowIdx + 1 : 1;
      const cName = headerRowIdx >= 0 ? data[headerRowIdx].findIndex(h => /name/i.test(h)) : 1;
      const target = String(name || '').trim().toLowerCase();
      for (let i = startIdx; i < data.length; i++) {
        if (cName >= 0 && String(data[i][cName] || '').trim().toLowerCase() === target) {
          sh.deleteRow(i + 1);
          return true;
        }
      }
      return false;
    }

    // Helper to upsert one guest row into Train / Bus / Hosur / Local
    function upsertOneGuest(g, prevName) {
      const tabName = g.tab || 'Train';
      const sh = ss.getSheetByName(tabName);
      if (!sh) throw new Error('Missing tab: ' + tabName);
      const data = sh.getDataRange().getDisplayValues();
      const headerRowIdx = data.findIndex(r => r.some(c => /name/i.test(c)) && r.filter(Boolean).length >= 2);
      if (headerRowIdx < 0) throw new Error('Header not found in ' + tabName);
      const headers = data[headerRowIdx].map(h => h.toLowerCase());
      const colOf = re => headers.findIndex(h => re.test(h));
      const cName = colOf(/name/), cAge = colOf(/^age/), cGen = colOf(/gender/), cBerth = colOf(/berth/),
            cId = colOf(/id\s*proof$/), cIdDet = colOf(/id.*detail/), cCnt = colOf(/count/),
            cMode = colOf(/^mode$/), cDate = colOf(/^date$/), cFrom = colOf(/^from$/), cPhone = colOf(/phone|mobile/),
            cPnr = colOf(/pnr|seat/), cVeh = headers.findIndex((h, idx) => idx !== cPnr && /train|vehicle/.test(h)),
            cSide = colOf(/^side$/), cRel = colOf(/relation/), cPrio = colOf(/priority/),
            cStay = colOf(/^stay$|accommodation/), cRoom = colOf(/^room$/), cNotes = colOf(/note|remark/);

      const matchName = String(prevName || g.name || '').trim().toLowerCase();
      let rowNum = -1;
      for (let i = headerRowIdx + 1; i < data.length; i++) {
        if (cName >= 0 && String(data[i][cName] || '').trim().toLowerCase() === matchName) { rowNum = i + 1; break; }
      }
      if (rowNum < 0) {
        rowNum = sh.getLastRow() + 1;
        const cSl = colOf(/sl/);
        if (cSl >= 0) sh.getRange(rowNum, cSl + 1).setValue(g.sl || rowNum - headerRowIdx);
      }
      const set = (c, v) => { if (c >= 0 && v !== undefined) sh.getRange(rowNum, c + 1).setValue(v); };
      set(cName, g.name); set(cAge, g.age); set(cGen, g.gender); set(cBerth, g.berth);
      set(cId, g.idType); set(cIdDet, g.idDetails); set(cCnt, g.count);
      set(cMode, g.modeLabel); set(cDate, g.date); set(cFrom, g.from); set(cPhone, g.phone);
      if (cVeh >= 0) { set(cVeh, g.vehicle); set(cPnr, g.pnr); }
      else if (cPnr >= 0) {
        const merged = g.vehicle && g.pnr && !String(g.pnr).includes(g.vehicle) ? (g.vehicle + ' / ' + g.pnr) : (g.pnr !== undefined ? g.pnr : g.vehicle);
        set(cPnr, merged);
      }
      set(cSide, g.side); set(cRel, g.relation); set(cPrio, g.priority);
      set(cStay, g.stay); set(cRoom, g.room); set(cNotes, g.notes);
      return { tab: tabName, row: rowNum };
    }

    function writeRoomsTab(roomItems) {
      const cfg = MODULE_TABS.rooms;
      const sh = ss.getSheetByName(cfg.tab);
      if (!sh) return;
      const rows = (roomItems || []).map(item =>
        cfg.cols.map(c => typeof item[c] === 'boolean' ? (item[c] ? 'Yes' : 'No') : (item[c] == null ? '' : item[c]))
      );
      if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, cfg.cols.length).clearContent();
      if (rows.length) sh.getRange(2, 1, rows.length, cfg.cols.length).setValues(rows);
    }

    // Upsert a single guest edit (moves across tabs cleanly if prevTab changed, and syncs Rooms atomically!)
    if (mod === 'guest_upsert' && body.guest) {
      const destTab = body.guest.tab || 'Train';
      if (body.prevTab && body.prevTab !== destTab) {
        deleteGuestRow(body.prevTab, body.prevName || body.guest.name);
      }
      const res = upsertOneGuest(body.guest, body.prevName);
      if (Array.isArray(body.rooms)) writeRoomsTab(body.rooms);
      logAudit(ss, 'UPSERT_GUEST', `${res.tab}: ${body.guest.name}`);
      return jsonOut({ ok: true, ...res, syncedAt: new Date().toISOString() });
    }

    // Batch upsert multiple guests (for Group PNR stamping & bulk room allocation)
    if (mod === 'guest_batch_upsert' && Array.isArray(body.guests)) {
      let count = 0;
      for (const entry of body.guests) {
        if (entry && entry.guest) { upsertOneGuest(entry.guest, entry.prevName); count++; }
      }
      if (Array.isArray(body.rooms)) writeRoomsTab(body.rooms);
      logAudit(ss, 'BATCH_UPSERT_GUESTS', `${count} guest(s) updated`);
      return jsonOut({ ok: true, count, syncedAt: new Date().toISOString() });
    }

    // Delete a single guest row from Train, Bus, Hosur, or Local tab by matching name
    if (mod === 'guest_delete' && body.name) {
      const tabName = body.tab || 'Train';
      const deleted = deleteGuestRow(tabName, body.name);
      if (Array.isArray(body.rooms)) writeRoomsTab(body.rooms);
      if (deleted) {
        logAudit(ss, 'DELETE_GUEST', `${tabName}: ${body.name}`);
        return jsonOut({ ok: true, tab: tabName, deleted: body.name, syncedAt: new Date().toISOString() });
      }
      return jsonOut({ ok: true, tab: tabName, note: 'Row already absent', syncedAt: new Date().toISOString() });
    }

    return jsonOut({ ok: false, error: 'Unknown module: ' + mod });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
