# SupportIQ

**SupportIQ** is a full‑stack customer support platform that provides portals for customers, IT staff, and administrators. It handles ticket management, agent devices, bot conversations, knowledge‑base articles, real‑time calls, and more.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Running the Application](#running-the-application)
- [Privacy mode](#privacy-mode)
- [Windows agent and installer](#windows-agent-and-installer)
- [Admin accounts and passwords](#admin-accounts-and-passwords)
- [Database](#database)
- [Troubleshooting](#troubleshooting)
- [Available Scripts](#available-scripts)
- [License](#license)
- [Credits](#credits)

---

## Project Overview

SupportIQ helps support teams track, prioritize, and resolve customer issues efficiently. The system includes:

- **Customer portal** – submit and view tickets, rate resolutions.
- **IT/Staff portal** – assign tickets, change status, add notes, manage agents and devices.
- **Admin portal** – user/agent management, reports, system settings.
- **Bot integration** – conversational flows for common queries.
- **Real‑time voice/video calls** – using WebRTC‑style signaling.
- **Knowledge‑base** – searchable articles (KB entries).

The backend is an **Express.js** API (Node.js) that can use either **SQLite** (default) or **MySQL/MariaDB** (optional). The frontend is a **React** single‑page application.

---

## Tech Stack

| Layer | Technology |
|------|------------|
| **Runtime** | Node.js (v20+) |
| **Backend** | Express.js, `mariadb` driver (MySQL) / `better-sqlite3` (SQLite) |
| **Frontend** | React 19, Vite, TypeScript |
| **UI Library** | Lucide React icons, custom CSS |
| **Database** | SQLite (default) or MySQL/MariaDB (optional) |
| **Testing** | Jest + React Testing Library |
| **Other** | `sql.js` (in‑memory SQLite for migrations), `dotenv` for env vars |

---

## Prerequisites

- **Node.js** >= 20 installed.
- (Optional) **MySQL/MariaDB** server if you want to use the MySQL backend instead of SQLite.
- **Git** (for cloning) – optional if you already have the files.

---

## Installation

1. **Clone the repo** (or unzip the project):

   ```bash
   git clone https://github.com/marissebeulah/supportiq.git
   cd supportiq
   ```

2. **Install dependencies**:

   ```bash
   npm install
   ```

   This installs both backend and frontend deps (express, react, etc.) plus `mariadb` and `sql.js`.

3. **Configure environment variables** – copy the example file and adjust:

   ```bash
   cp .env.example .env   # if present; otherwise create .env
   ```

   Required variables (defaults are commented):

   ```env
   # Server
   PORT=3000

   # Database – SQLite (default)
   DB_TYPE=sqlite        # or "mysql" to use MySQL

   # MySQL (only if DB_TYPE=mysql)
   DB_HOST=127.0.0.1
   DB_PORT=3308          # project default; change if your MySQL runs on 3306
   DB_USER=root
   DB_PASSWORD=          # leave empty for no password
   DB_NAME=supportiq

   # Optional: JWT secret, etc.
   ```

4. **Database setup** (skip if you stay with SQLite):

   - **SQLite** – the app creates and seeds `data/supportiq.db` on first run.
   - **MySQL** – ensure the server is running and the `supportiq` database exists (the migration script can create it):

     ```bash
     npm run db:migrate     # reads DB_* env vars and applies server/migrations/*.sql
     ```

5. **Start the development server**:

   ```bash
   npm run dev
   ```

   The frontend will be available at `http://localhost:3000` (or the port you set).

---

## Social sign-in (Google and Facebook)

Customers can sign in with Google or Facebook instead of creating a password. The login page shows a **Continue with …** button only for providers that have credentials configured; a provider without credentials is hidden, so nobody is sent to a page that can only fail.

Settings are the four environment variables below. They can be set in the process environment or in `.env` in the project root, which `server/env.js` loads at start-up; a value already present in the environment always wins over the file. Restart the server after changing them.

```env
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
FACEBOOK_APP_ID=
FACEBOOK_APP_SECRET=
APP_BASE_URL=          # optional; public origin, e.g. https://support.example.com
```

### What the portal reads

Only the profile basics: verified email address, display name, and profile photo. The photo is stored on the account (`users.avatar_url`) and shown in the portal; nothing else is requested and nothing is ever posted to the provider.

- First sign-in creates a **customer** account with no password, so the password form can never be used to sign in to it.
- If a SupportIQ account already uses that email, the provider is linked to it: the existing name, password, and ticket history are kept, and the password keeps working.
- A provider that reports an unverified email, or shares no email at all, is refused with an explanation on the login page.
- Supported providers are defined in `server/oauth.js`; adding another is one object there.

### Google

Google Cloud Console → **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**:

- Authorised redirect URIs: one for each way you open the app (Google allows several).
  - `http://localhost:5173/api/auth/oauth/google/callback` — `npm run dev`
  - `http://localhost:3001/api/auth/oauth/google/callback` — the built app served by Express
  - `https://localhost:5173/api/auth/oauth/google/callback` — `npm run dev:https`
- Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
- Google accepts plain `http` only for `localhost`. To try it from another device, start `npm run dev:https` and register the `https://<host>:5173/api/auth/oauth/google/callback` URI instead.

### Facebook

[developers.facebook.com](https://developers.facebook.com) → **Create app → Facebook Login → Settings**:

- Valid OAuth redirect URIs: `http://localhost:5173/api/auth/oauth/facebook/callback` for `npm run dev`, `http://localhost:3001/api/auth/oauth/facebook/callback` for the built app, and the matching `https://…:5173` URIs for `npm run dev:https`.
- Set `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`.
- The app must be in **Live** mode before people outside its assigned roles can sign in.

Without `APP_BASE_URL`, the redirect URI is built from the origin used to open the page: the Vite dev server proxies `/api` without rewriting the host, so `npm run dev` yields the `:5173` URI and the built server yields the `:3001` one. Set `APP_BASE_URL` when the app is reached at a hostname or proxy Express cannot see; it overrides the origin, and the value must match what you registered with the provider exactly. `GET /api/auth/oauth/providers` reports each provider's `configured` flag, which is what decides whether its button appears.

---

## Running the Application

| Command | Description |
|---------|-------------|
| `npm run dev` | Starts Vite + Express in development mode (hot‑reload for front‑end, nodemon‑like for back‑end). |
| `npm run dev:https` | Same, but serves the app over HTTPS on port **5173** so camera, microphone, calls, and remote support work from other devices on the LAN. |
| `npm run firewall:open` | Adds Windows Firewall inbound rules for ports 5173 and 3001 (run once from an elevated terminal). |
| `npm run sync` | Pull the latest code from GitHub safely: stops if the API is running, backs up the database, clears stale SQLite journals, keeps your local data, and verifies integrity afterwards. |
| `npm start` | Production build – first run `npm run build` then `node server/index.js`. |
| `npm run build` | Compile TypeScript and bundle the React app into `dist/`. |
| `npm test` | Run the test suite. Files run one at a time (`--test-concurrency=1`) because every test process opens the same SQLite file, and parallel runs intermittently failed on its lock. |
| `npm run db:migrate` | Apply pending SQL migrations (MySQL/MariaDB only). |
| `npm run db:reset` | Delete `data/` (database, uploads, backups); the next start recreates and seeds the database. |
| `npm run db:seed` | Rebuild the database from the tracked dump `data/supportiq.sql`. Add `-- --force` to replace an existing database; it is backed up first. |
| `npm run build:agent` | Compile the Windows agent (`csc.exe` from .NET Framework 4.x). Windows only. |
| `npm run build:installer` | Build the agent and wrap it in the Inno Setup installer. Windows only, needs Inno Setup 6 or 7. |
| `npm run install:agent` | Build, install to `%LOCALAPPDATA%\Programs\SupportIQ`, and restart the tray app on this PC. |
| `npm run build:apk` | Build the Android app: `android/build/SupportIQ-<version>.apk`. Needs a JDK 17 and Android SDK 34 (see [Android app](#android-app-apk)). |

---

## LAN access, calls, and remote support

To use SupportIQ from another device on the same network:

1. Start the HTTPS server (it replaces `npm run dev` on port 5173):

   ```bash
   npm run dev:https
   ```

   The console prints `Local: https://localhost:5173` and `Network: https://<LAN-IP>:5173`.

2. On the first visit the browser warns about the self-signed development
   certificate. Choose **Advanced → Proceed**, or install `.certs/dev.cer`
   once on that device. The same file is served at `/dev-cert.cer`.

3. If other devices cannot connect, open Windows Firewall once from an
   **elevated** PowerShell:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/open-firewall.ps1
   ```

4. Voice and video calls require HTTPS (or localhost); they will not work over
   `http://<LAN-IP>:5173`. Both participants must be signed in and online.

5. Remote desktop control uses the native **SupportIQ Agent**, not the browser
   alone. On the customer's Windows PC, open the request, click **Set up this
   PC**, run the installer (see [Windows agent and
   installer](#windows-agent-and-installer)), and leave the agent in the tray. IT can then request
   a session from the same request page. Phones and devices without the agent
   can be called, but cannot be remote-controlled.

6. During a session the technician can switch on **Privacy mode** (the eye
   button in the remote viewer). See [Privacy mode](#privacy-mode).

---

## Privacy mode

Privacy mode covers the customer's own screen with a full-screen "secure support
session" animation while the technician keeps seeing and controlling the real
desktop underneath. It is switched on from the eye button in the remote viewer,
and everything still stops with **Stop sharing**.

What the agent guarantees, and why:

- **The overlay never takes keyboard focus.** It is click-through
  (`WM_NCHITTEST` → `HTTRANSPARENT`), it hands the foreground window back in
  `SetVisibleCore`/`OnActivated`, and it answers `WM_MOUSEACTIVATE` with
  `MA_NOACTIVATE`. Without this the overlay became the focused window and every
  injected keystroke was posted to it and discarded, which looked like the
  customer's PC freezing.
- **The technician still sees the desktop.** The overlay is excluded from the
  agent's own capture with `WDA_EXCLUDEFROMCAPTURE`, so the animation never
  shows up in the viewer.
- **The customer sees no pointer.** Injected mouse movement is a real cursor
  move, so the system arrow is replaced with a fully transparent one
  (`SetSystemCursor`) for as long as the overlay is up. The pointer is restored
  with `SPI_SETCURSORS` when the overlay closes, when the agent exits, and when
  the agent starts — the last one covers a previous run that was killed.
- **The technician still sees a cursor.** Because the real arrow is blank, the
  capture loop draws an arrow at the last injected position while privacy mode
  is active.

Known limitations:

- Only the standard system arrow is blanked. An app that paints its own cursor
  (some games, CAD) can still draw one over the privacy screen.
- If the agent is force-killed while privacy is on, the pointer stays invisible
  until the agent is started again.
- Elevated windows (Task Manager, UAC prompts) ignore injected input.

A step-by-step verification list lives in
[docs/privacy-mode-checklist.md](docs/privacy-mode-checklist.md).

## Windows agent and installer

The portal's **Set up this PC** button does not hand out a bare exe. It serves an
Inno Setup build that carries the SupportIQ logo on the file and in the wizard,
installs per user to `%LOCALAPPDATA%\Programs\SupportIQ` without admin rights,
adds Start Menu shortcuts, shows up in **Apps & features** with its own
uninstaller, and starts the agent already paired.

```bash
npm run build:agent      # agent/build/SupportIQ-Agent.exe
npm run build:installer  # agent/build/SupportIQ-Agent-Setup.exe
```

`build:installer` compiles the agent first, then calls the Inno Setup compiler
(`ISCC.exe`). It is found in the usual install folders; set `INNO_SETUP_ISCC` if
it lives elsewhere. The version comes from `AGENT_VERSION` in
`server/routes/agent.routes.js` and is stamped into the exe's `FileVersion` and
the setup's version, so there is one place to bump it.

Build outputs live in `agent/build/`, which is not committed: rebuild on the
machine that serves downloads. Without the setup, the portal falls back to a
`.cmd` downloader for development.

### Pairing from the download name

The server names the download
`SupportIQ-Agent-Setup-<hex(server URL)>-<CODE>.exe`, and the installer decodes
that name back into `--server=… --code=…` when it starts the agent
(`ReadPairingFromName` in `agent/installer/SupportIQ-Agent.iss`). Because the
pairing details never touch the file's contents, the bytes the customer
downloads are exactly the bytes that were built and signed. A browser's
`(1)` duplicate suffix is tolerated, and a name that does not decode simply
starts the agent unpaired instead of pairing it with the wrong server.

### Brand art

The icon and wizard images are generated from `public/favicon.svg`:

```bash
node scripts/make-icon.mjs
```

That writes `agent/assets/supportiq.ico` (16–256 px, used by the exe, the setup
and the shortcuts) and `wizard-large.bmp` / `wizard-small.bmp` for the setup
wizard. Re-run it whenever the logo changes.

### Code signing

```bash
SUPPORTIQ_SIGN_PFX=C:\certs\supportiq.pfx SUPPORTIQ_SIGN_PASSWORD=… npm run build:installer
```

With both variables set, `build:agent` and `build:installer` sign their output
with Authenticode (`Set-AuthenticodeSignature`, SHA-256, timestamped by
default). `SUPPORTIQ_SIGN_TIMESTAMP` overrides the timestamp server; an empty
value skips timestamping. No certificate is stored in this repository.

A CA-issued certificate (OV/EV or a cloud signing service) is what gives the
download a trusted publisher and builds SmartScreen reputation; a self-signed
certificate only proves the file was not altered, and Windows still warns. Check
a build with:

```powershell
Get-AuthenticodeSignature agent\build\SupportIQ-Agent-Setup.exe | Format-List Status, SignerCertificate
```

CI is in `.github/workflows/ci.yml` (tests and the web build on every push and
pull request) and `.github/workflows/release.yml` (a Windows job that builds the
agent and installer on a `v*` tag or on demand, then attaches both to the GitHub
release). To sign release builds, add two repository secrets:

| Secret | Value |
|--------|-------|
| `SUPPORTIQ_SIGN_PFX_BASE64` | The `.pfx` file, base64-encoded (`[Convert]::ToBase64String([IO.File]::ReadAllBytes('supportiq.pfx'))`) |
| `SUPPORTIQ_SIGN_PASSWORD` | The `.pfx` password |

Without those secrets the workflow still builds and publishes, marks the run as
unsigned in the log, and you can download the exes from the run's artifacts.
With them, the job fails if the resulting installer is not `Valid`, so an
unsigned build can never be published by accident.

## Android app (APK)

`npm run build:apk` writes `android/build/SupportIQ-<version>.apk`. It is a
native shell around the same portal: sign in, raise and follow requests, read
updates, send attachments, and take calls with the phone's camera and
microphone. Downloads go to the phone's **Downloads** folder and the Android
back button walks the portal history.

The APK does **not** make a phone remote-controllable. Remote control still
needs the Windows agent on the machine being controlled.

On first launch the app asks for the server address — for example
`https://192.168.1.10:5173` for `npm run dev:https`, or
`http://192.168.1.10:3001` for the built server. **⋮ → Server address** changes
it later (that menu also has Reload and Open in browser). A LAN server with a
self-signed certificate warns once per address; **Continue** trusts it for that
run.

Building it needs, without Android Studio:

- **JDK 17** — `JAVA_HOME`, or a `jdk-17*` folder inside `.tools/`.
- **Android SDK platform 34 and build-tools 34** — `ANDROID_HOME`, or
  `.tools/android-sdk`. The command-line tools install them with
  `sdkmanager "platforms;android-34" "build-tools;34.0.0"`.

The script calls `aapt2`, `javac`, `d8`, `zipalign` and `apksigner` directly, so
no Gradle download is involved. The version comes from `package.json` and the
package name is `app.supportiq`.

The running server hands the newest build out at `/download/android`, and the
sign-in page has a **Get the Android app** link that points there, so customers
can install it straight from the browser. Install on a phone with
`adb install -r android/build/SupportIQ-<version>.apk`, or copy the file across
and open it. Builds are signed with a local key in
`android/.keystore` unless `SUPPORTIQ_APK_KEYSTORE` (with
`SUPPORTIQ_APK_STOREPASS`, `SUPPORTIQ_APK_KEYPASS`, `SUPPORTIQ_APK_ALIAS`) points
at a release key. Keep the same key between builds: Android refuses to upgrade
an app signed by a different one.

Known limits of the shell: Google and Facebook refuse to complete sign-in
inside an embedded WebView, so use the email and password form on phones.

## Admin accounts and passwords

**Admin → Accounts** has three tabs: IT staff, Admins, and Customers.

- **Admins** lists every administrator account. **Add admin** creates one with
  a name, email, and initial password (8–128 characters); the account is active
  immediately and can sign in with that password. Duplicate emails are refused.
- **Edit password** appears only on your own row. It asks for your current
  password and a new one, and signs out your other sessions while keeping the
  one you are using. This is the same endpoint as any other password change:
  `POST /api/auth/change-password`.
- Resetting an IT staff member's password from the IT staff tab also clears
  their sessions, so they have to sign in again with the new password.

**Admin → Roles & permissions** is a read-only matrix: pick a role and see
exactly which privileges it has. Role boundaries are fixed in code rather than
editable per account, so every account with the same role has the same limits.

## Database

### SQLite (default)

- The database file is `data/supportiq.db` (created automatically).
- It is **not tracked by git**. SQLite rewrites it on every run, so it showed up
  as a modification after each session and could be replaced by a pull. A
  tracked database plus stale `-wal`/`-shm` journals is also what used to break
  sign-in with "database disk image is malformed". `.gitignore` covers
  `data/*.db`, `data/*.db-wal`, `data/*.db-shm`, and `data/*.db-journal`.
- On first start the server creates the schema and seeds the demo accounts, so a
  fresh clone works with no extra step. See [Demo accounts](#demo-accounts).
- `data/supportiq.sql` is a tracked dump of a populated database; `npm run
  db:seed` rebuilds the database from it.
- All schema and seed data live in `server/migrations/` and `server/seed.js`.
- No extra server required; perfect for local development and testing.

### Demo accounts

The seeded accounts all use the password `support123`:

| Email | Role |
|-------|------|
| `admin@supportiq.app` | Admin |
| `alex@supportiq.app` | IT support |
| `priya@supportiq.app` | IT support |
| `marcus@supportiq.app` | IT support |
| `maya@northwind.co` | Customer |
| `daniel@lumenpay.io` | Customer |
| `elena@arclight.health` | Customer |

Accounts you register yourself keep their own passwords.

### MySQL / MariaDB (optional)

- Set `DB_TYPE=mysql` and fill in the `DB_*` env vars.
- Run `npm run db:migrate` to create the `supportiq` schema and apply the two migration files:

  - `server/migrations/001_initial_schema.sql` – core tables (`users`, `tickets`, `messages`, …)
  - `server/migrations/002_text_column_defaults.sql` – ALTER TABLE defaults

- The migration script also creates the database if it does not exist, using `CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`.

---

## Troubleshooting

### "Can't reach SupportIQ" when signing in

The web app is served by Vite, but every login, ticket, and call goes to the
API on port 3001. If the API is not running, the frontend still loads and the
login form can only report that the request failed — no password is ever checked.

Check whether the API is alive:

```bash
curl http://localhost:3001/api/health
```

If nothing answers, start the stack again with `npm run dev:https` (or
`npm run dev`). It prints whether it started its own API or reused one that was
already running, and if it reused one that later stops answering it starts its
own. Any HTTP status means the API is up; a connection error means it is not.

### "Email or password is incorrect"

The credentials are checked against the local database. The seeded accounts are
listed under [Demo accounts](#demo-accounts) and use `support123`; an account you
registered has the password you chose. You can request a reset link from the
sign-in page (`POST /api/auth/forgot-password`).

### "database disk image is malformed"

Usually a stale `-wal`/`-shm` journal left by a killed server, or a database file
replaced while the server was running.

1. Stop the dev server.
2. Run `npm run db:reset` to recreate and reseed an empty database, or
   `npm run db:seed -- --force` to rebuild it from `data/supportiq.sql`
   (the current file is backed up to `data/backups/` first).

### The certificate warning on another device

Install `.certs/dev.cer` once on that device, or open `/dev-cert.cer` from the
server and trust it.

---

## License

This project is **private** and source‑available. If you need a license grant, please contact the repository owner.

---

## Credits

- Developed by **Marisse Beulah** – see the GitHub profile for more details.
- Icons from **Lucide React**.
- Built with **Node.js**, **Express**, **React**, **Vite**, and **TypeScript**.

---

**Happy supporting!** 🎉
