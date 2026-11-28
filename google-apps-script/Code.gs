/**
 * Two-way Google Sheets Sync Web App for the Wedding Organiser Portal.
 * Security: Uses POST-only requests signed with SHA-256(SYNC_SECRET + ":" + timestamp)
 * valid for 5 minutes — the raw secret token is NEVER sent in URLs or request bodies.
 *
 * SETUP / UPDATE:
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Paste this entire file and set SYNC_SECRET below to match wedding/.sync.json ("token").
 * 3. First time: Deploy -> New deployment -> Web app -> Execute as: Me, Who has access: Anyone.
 *    Updating an existing deployment (keeps the SAME URL):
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

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!verifySigned(body.ts, body.sig)) {
      return jsonOut({ ok: false, error: 'Unauthorized (signature mismatch or clock skew)' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // Pull latest planning tabs via signed POST (never puts secrets in URL)
    if (body.action === 'pull') {
      return jsonOut({ ok: true, syncedAt: new Date().toISOString(), modules: readAllModules(ss) });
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

    // Upsert a single guest edit into Train or Bus tab by matching name (safe: never wipes merged date rows)
    if (mod === 'guest_upsert' && body.guest) {
      const g = body.guest;
      const tabName = g.tab || 'Train';
      const sh = ss.getSheetByName(tabName);
      if (!sh) return jsonOut({ ok: false, error: 'Missing tab: ' + tabName });
      const data = sh.getDataRange().getDisplayValues();
      const headerRowIdx = data.findIndex(r => r.some(c => /name/i.test(c)) && r.filter(Boolean).length >= 2);
      if (headerRowIdx < 0) return jsonOut({ ok: false, error: 'Header not found in ' + tabName });
      const headers = data[headerRowIdx].map(h => h.toLowerCase());
      const colOf = re => headers.findIndex(h => re.test(h));
      const cName = colOf(/name/), cAge = colOf(/^age/), cGen = colOf(/gender/), cBerth = colOf(/berth/),
            cId = colOf(/id\s*proof$/), cIdDet = colOf(/id.*detail/), cCnt = colOf(/count/),
            cSide = colOf(/^side$/), cRel = colOf(/relation/), cPrio = colOf(/priority/);

      const matchName = String(body.prevName || g.name || '').trim().toLowerCase();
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
      set(cSide, g.side); set(cRel, g.relation); set(cPrio, g.priority);
      logAudit(ss, 'UPSERT_GUEST', `${tabName}: ${g.name}`);
      return jsonOut({ ok: true, tab: tabName, row: rowNum, syncedAt: new Date().toISOString() });
    }

    return jsonOut({ ok: false, error: 'Unknown module: ' + mod });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
