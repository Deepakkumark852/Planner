# Wedding Planner (Password-Locked Static Site)

Organiser-only Tamil + English dashboard built from your normalized 7-tab Google Sheet (`Guests`, `Rooms`, `Events`, `Vendors`, `Expenses`, `Tasks`, `Notes` + `AuditLog`) and encrypted with AES-256-GCM (PBKDF2-SHA256, 600,000 iterations) before publishing to GitHub Pages.

## Google Sheet Schema (Zero Duplication)

| Tab | Purpose | Auto Formulas |
| :--- | :--- | :--- |
| **`Guests`** | Single row per guest/family (`ID`, identity, onward travel, return travel, stay/room, notes) | — |
| **`Rooms`** | Room inventory only (`Hotel`, `Room No`, beds, floor, elder-friendly, status) | `K:L` compute Assigned Guests & Occupancy live from `Guests!V` |
| **`Events`** | Ceremonies (`Type=Ceremony`) and Meals (`Type=Meal`, expected guests & Panthi size) | Public invite shows Ceremonies only |
| **`Vendors`** | Vendor directory & contract quote | `I:J` compute Paid & Balance live from `Expenses` |
| **`Expenses`** | Single payment ledger (direct + vendor-linked payments, `Paid By` family cost split) | — |
| **`Tasks`** | Milestone tasks (`Kind=Task`) and shopping/ritual supplies (`Kind=Purchase`) | — |
| **`Notes`** | Shared organiser announcements & pinned decisions (`AuditLog` records every sync) | — |

## 1. Set your real password (do this before publishing)

Create a file named `.secret` inside this `wedding/` folder containing your passphrase on the first line (at least 12 characters — e.g., a 4-word phrase you share only with organisers).

`.secret`, `.salt`, `.sync.json`, `data/`, and `preview/` are all in `.gitignore` so they are never pushed to GitHub.

## 2. Update wedding details (optional)

Edit `config.json` to update:
- `wedding.date`, `wedding.muhurthamTime`, `wedding.venue`, `wedding.venueAddress`
- `irctcAdvanceDays` and `irctcOpenTime`
- `activeTabs` (defaults to `["Guests", "Rooms", "Events", "Vendors", "Expenses", "Tasks", "Notes"]`)

## 3. Refresh & rebuild after editing the Google Sheet

```powershell
# Pull latest Google Sheet tabs and rebuild encrypted site
npm run refresh

# Or rebuild from local data/sheet.json
npm run build
```

To inspect an unencrypted local copy in your browser without typing the password:
```powershell
npm run preview
# Generates preview/public.html and preview/app.html (git-ignored, never publish)
```

## 4. Publish to GitHub Pages

1. Push `wedding/` (including `docs/`) to your GitHub repository. Even on a public repo, `docs/organiser.html` contains only AES-256-GCM ciphertext — zero guest names or details are visible without the password.
2. In GitHub: **Settings → Pages → Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: `main`, folder: `/docs`
3. Open your GitHub Pages URL for the **Public Guest Invitation Page** (`docs/index.html`) and `/organiser.html` for the password-locked Organiser Portal.

## 5. Enable / Update Real-Time Google Sheets Sync

1. Open your Google Sheet → **Extensions → Apps Script**.
2. Paste the contents of `google-apps-script/Code.gs` and set `SYNC_SECRET` on line 12 to match `wedding/.sync.json` (`"token"`).
3. Click **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy** (this keeps your existing Web App URL unchanged).
   - Execute as: **Me**
   - Who has access: **Anyone** (every request requires a valid SHA-256 signed timestamp token)
4. Run `npm run build` and push `docs/` — your sync token is stored **only inside the AES-256-GCM encrypted `docs/organiser.html`**, never in the public page!
