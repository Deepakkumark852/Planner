# Wedding Planner (Password-Locked Static Site)

Organiser-only Tamil + English dashboard built from your Google Sheet and encrypted with AES-256-GCM (PBKDF2-SHA256, 600,000 iterations) before publishing to GitHub Pages.

## 1. Set your real password (do this before publishing)

Create a file named `.secret` inside this `wedding/` folder containing your passphrase on the first line (at least 12 characters — e.g., a 4-word phrase you share only with organisers).

`.secret`, `.salt`, `data/`, and `preview/` are all in `.gitignore` so they are never pushed to GitHub.

## 2. Update wedding details (optional)

Edit `config.json` to add:
- `wedding.date` (format `YYYY-MM-DD`, e.g. `"2027-01-31"`)
- `wedding.venue` (hall name in Madurai)
- `tabs.Bus.date` (travel date for the van)
- Any new tabs you add to the Google Sheet (e.g. `"Return Train"` or `"Return Van"` with `"direction": "return"`).

## 3. Refresh & rebuild after editing the Google Sheet

Whenever you update the Google Sheet (for example, after adding ages/genders or return trips):

```powershell
# Rebuild encrypted site from local data/sheet.json
npm run build
```

(To re-fetch the latest Google Sheet data, ask me to refresh it, or run `npm run refresh` where `gsheets` is available.)

To inspect an unencrypted local copy in your browser without typing the password:
```powershell
npm run preview
# Opens preview/app.html (git-ignored, never publish this file)
```

## 4. Publish to GitHub Pages

1. Create a GitHub repository (can be public or private if you have GitHub Pro; even on a public repo, `docs/index.html` contains only AES-256-GCM ciphertext — zero guest names or details are visible without the password).
2. Inside `wedding/`, initialize git and push:
   ```powershell
   git init
   git add .
   git commit -m "Initial encrypted wedding planner"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<repo-name>.git
   git push -u origin main
   ```
3. In GitHub: **Settings → Pages → Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: `main`, folder: `/docs`
   - Click **Save**
4. Open `https://<your-username>.github.io/<repo-name>/` to see the **Public Guest Invitation Page** (`docs/index.html`). Tap **🔒 Organisers** (or visit `/organiser.html`) and enter your passphrase to unlock the organiser portal.

## 5. Enable Real-Time Google Sheets Sync (Optional, 2-minute one-time setup)

By default, edits made in the Organiser Portal save locally on your device (`localStorage`), with **📋 Copy for Sheet** and **⬇️ Export Changes (JSON)** buttons.

To make every **Add / Edit / Delete / Status toggle** sync directly to Google Sheets in real time:
1. Open your Google Sheet → **Extensions → Apps Script**.
2. Paste the contents of `google-apps-script/Code.gs` and replace `CHANGE_ME_TO_A_RANDOM_SECRET` with a random secret token.
3. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone** (still requires your secret token for every read/write)
4. Copy the Web App URL (`https://script.google.com/macros/s/.../exec`) and paste both `webAppUrl` and `token` into `config.json` under `"sync"`.
5. Run `npm run build` and push `docs/` — your sync token is stored **only inside the AES-256-GCM encrypted `docs/organiser.html`**, never in the public page!


