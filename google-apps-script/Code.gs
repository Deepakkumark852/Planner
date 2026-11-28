/**
 * Two-way Google Sheets Sync Web App — Ultra-Lean 6-Tab Normalized Schema.
 * Tabs: Guests, Rooms, Events (Ceremonies+Meals), Vendors, Expenses, Tasks (Tasks+Supplies), Notes (+ AuditLog).
 * Security: POST-only requests signed with SHA-256(SYNC_SECRET + ":" + timestamp) valid for 5 minutes.
 *
 * UPDATE DEPLOYMENT (keeps the SAME Web App URL):
 * 1. Open Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this file and keep your existing SYNC_SECRET on line 12.
 * 3. Deploy -> Manage deployments -> pencil icon (Edit) -> Version: New version -> Deploy.
 */

const SYNC_SECRET = 'CHANGE_ME_TO_A_RANDOM_SECRET';

// Only data columns are written — live formula columns (Rooms!K:L and Vendors!I:J) stay untouched!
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

function normDate(s) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const dmy = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/.exec(s);
  if (!dmy) return s;
  let [, d, mo, y] = dmy;
  if (y.length === 2) y = '20' + y;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

function safeCell(c, v) {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v == null) return '';
  if (c === 'phone' && typeof v === 'string' && /^\+/.test(v)) return "'" + v;
  return v;
}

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

function readAllData(ss) {
  const out = {};
  for (const [key, cfg] of Object.entries(TABLES)) {
    const sh = ss.getSheetByName(cfg.tab);
    if (!sh || sh.getLastRow() < 2) { out[key] = []; continue; }
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, cfg.cols.length).getDisplayValues();
    out[key] = vals
      .filter(r => r.some(c => String(c || '').trim() !== ''))
      .map(r => {
        const o = {};
        cfg.cols.forEach((c, i) => {
          let v = String(r[i] || '').trim();
          if (NUM_COLS.has(c)) v = c === 'count' ? Math.max(1, Number(v.replace(/[₹,\s]/g, '')) || 1) : (Number(v.replace(/[₹,\s]/g, '')) || 0);
          else if (BOOL_COLS.has(c)) v = /^yes|true|1$/i.test(v);
          else if (DATE_COLS.has(c) && key !== 'notes' && v) v = normDate(v);
          o[c] = v;
        });
        return o;
      });
  }
  return out;
}

function writeTable(ss, mod, items) {
  const cfg = TABLES[mod];
  const sh = ss.getSheetByName(cfg.tab);
  if (!sh) throw new Error('Missing tab: ' + cfg.tab);
  const rows = (items || []).map(item => cfg.cols.map(c => safeCell(c, item[c])));
  const lastRow = Math.max(sh.getLastRow(), rows.length + 1);
  if (lastRow > 1) sh.getRange(2, 1, lastRow - 1, cfg.cols.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, cfg.cols.length).setValues(rows);
  return { tab: cfg.tab, count: rows.length };
}

function toGuestRow(g) {
  return TABLES.guests.cols.map(c => {
    const v = g[c];
    if (c === 'count') return Math.max(1, Number(v || 1));
    return safeCell(c, v);
  });
}

function upsertGuests(ss, list) {
  const sh = ss.getSheetByName('Guests');
  if (!sh) throw new Error('Missing tab: Guests');
  const ncols = TABLES.guests.cols.length;
  const lastRow = sh.getLastRow();
  const existing = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, 2).getDisplayValues() : [];
  const idToRow = {};
  existing.forEach((r, i) => { const id = String(r[0] || '').trim(); if (id) idToRow[id] = i + 2; });

  let nextRow = Math.max(2, lastRow + 1);
  for (const g of list) {
    if (!g || !g.name) continue;
    const rowVals = [toGuestRow(g)];
    const targetRow = g.id && idToRow[g.id] ? idToRow[g.id] : nextRow++;
    sh.getRange(targetRow, 1, 1, ncols).setValues(rowVals);
    if (g.id) idToRow[g.id] = targetRow;
  }
  return list.length;
}

function deleteGuestById(ss, id) {
  const sh = ss.getSheetByName('Guests');
  if (!sh || sh.getLastRow() < 2) return false;
  const ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0] || '').trim() === String(id || '').trim()) {
      sh.deleteRow(i + 2);
      return true;
    }
  }
  return false;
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

    // Pull all 7 normalized tables in one call
    if (body.action === 'pull') {
      return jsonOut({ ok: true, syncedAt: new Date().toISOString(), data: readAllData(ss) });
    }

    const mod = body.module;

    // Single guest upsert (fast 1-row update by stable ID)
    if (mod === 'guest_upsert' && body.guest) {
      upsertGuests(ss, [body.guest]);
      if (Array.isArray(body.rooms)) writeTable(ss, 'rooms', body.rooms);
      logAudit(ss, 'UPSERT_GUEST', `${body.guest.id || ''}: ${body.guest.name}`);
      return jsonOut({ ok: true, id: body.guest.id, syncedAt: new Date().toISOString() });
    }

    // Batch guest upsert (Group PNR stamping, Copy Onward->Return, Room rename/delete cleanup)
    if (mod === 'guest_batch_upsert' && Array.isArray(body.guests)) {
      const n = upsertGuests(ss, body.guests);
      if (Array.isArray(body.rooms)) writeTable(ss, 'rooms', body.rooms);
      logAudit(ss, 'BATCH_GUESTS', `${n} guest(s) updated`);
      return jsonOut({ ok: true, count: n, syncedAt: new Date().toISOString() });
    }

    // Delete single guest by stable ID
    if (mod === 'guest_delete' && body.id) {
      const ok = deleteGuestById(ss, body.id);
      if (ok) logAudit(ss, 'DELETE_GUEST', `${body.id}: ${body.name || ''}`);
      return jsonOut({ ok: true, deleted: ok, syncedAt: new Date().toISOString() });
    }

    // Multi-table atomic write (e.g., Vendors status + Expenses payment row together)
    if (mod === 'multi' && body.tables && typeof body.tables === 'object') {
      const counts = {};
      for (const [k, items] of Object.entries(body.tables)) {
        if (TABLES[k] && Array.isArray(items)) counts[k] = writeTable(ss, k, items).count;
      }
      logAudit(ss, 'SYNC_MULTI', JSON.stringify(counts));
      return jsonOut({ ok: true, counts, syncedAt: new Date().toISOString() });
    }

    // Standard full-table sync for any of the 7 tabs
    if (TABLES[mod]) {
      const res = writeTable(ss, mod, body.items);
      logAudit(ss, 'SYNC_' + res.tab.toUpperCase(), `${res.count} row(s) updated`);
      return jsonOut({ ok: true, ...res, syncedAt: new Date().toISOString() });
    }

    return jsonOut({ ok: false, error: 'Unknown module: ' + mod });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
