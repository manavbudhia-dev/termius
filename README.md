# ZealTerm

A self-hosted SSH client for Windows/Linux/macOS (Electron) and Android (Capacitor). It covers what Termius sells in its Pro and Team plans: an encrypted vault, sync between devices, team vaults, live session sharing and AI. You run the sync server yourself.

## Features

| Area | What you get |
|---|---|
| Terminal | Tabs, split view (up to 4), broadcast typing to all terminals, search, 10 themes, font zoom, copy-on-select, clickable links, visual bell |
| Connections | SSH (password, key, keyboard-interactive, ssh-agent), multi-hop jump hosts, agent forwarding (desktop), Telnet (desktop), keepalive, env vars, startup snippet per host |
| Organisation | Nested groups with inherited defaults (username, port, identity, key, jump host), tags, colours, search, import from `~/.ssh/config` |
| Keychain | Generate Ed25519 / RSA 2048 / RSA 4096 keys, import OpenSSH/PEM keys, reusable identities, one-click "install public key on host" |
| SFTP | Dual-pane local ↔ remote on desktop (drag & drop, folder transfers with progress), single pane on phone (upload from phone, download to Downloads/ZealTerm), rename, delete (recursive), chmod, new folder, built-in text editor |
| Port forwarding | Local, remote and dynamic (SOCKS5) rules, start/stop, auto-start on launch |
| Snippets | Variables (`${name}` prompts), run on many hosts at once with collected output, paste into session, open terminals and type |
| Autocomplete | Suggestions from command history and snippets (Ctrl+Space or tap), optional AI completion |
| AI | Plain English to command (Ctrl+Shift+I), explain selected output or errors. Use your own Anthropic or OpenAI-compatible key (OpenAI, Groq, OpenRouter, Ollama) |
| Security | Vault encrypted with AES-256-GCM (PBKDF2 310k), auto-lock, "stay unlocked" through the OS keychain (Windows DPAPI / Android Keystore), host key verification with change warnings, known hosts list |
| Session logs | Every session can be recorded (encrypted, kept on the device), with viewer and plain-text export |
| Sync (Pro) | End-to-end encrypted sync across PC and phone. The server only stores ciphertext |
| Teams (Team plan) | Shared team vaults (hosts, groups, keys, identities, snippets, forwards), members added by public-key fingerprint, the team key rotates when someone is removed |
| Session sharing | Share a live terminal with a code. Viewers can watch or, if you allow it, type. End-to-end encrypted |
| Server dashboard | CPU, RAM and disk; Docker apps with start, stop, restart, logs and shell; alerts when an app crashes; which app uses which port |
| Fix this error | Spots failed commands. Built-in fixes for common problems (port in use, container name conflict, Docker permission, missing command, disk full) work without AI; AI handles the rest. Steps run in place |
| Connection doctor | Explains why a server won't connect (DNS, firewall timeout or refused port, login problems), with Oracle Cloud steps and your current public IP |
| One-tap deploy | Every Docker Compose project gets Deploy (git pull, then rebuild, shown live), restart and logs. Custom deploy command per project |
| Risky-command guard | Asks before `rm -rf` on system or home folders, deleting Docker volumes, stopping SSH, firewall resets, disk formatting, `DROP DATABASE` and similar, with a plain explanation |
| Smart saved commands | Offers to save a command after you run it 3 times; shows the most-used commands for each server |
| AI agent | Give it a goal. It proposes one command at a time, waits for your approval (with an extra check on risky steps), reads the output and summarises at the end |
| Phone alerts | A server-side monitor (cron, every 5 minutes) sends ntfy or Telegram notifications when an app goes down, a site stops answering, the disk or memory fills up, or an SSL certificate is near expiry, and again when it's fixed |
| Backups | Daily tar backups of your app folders and Docker volumes, with automatic rotation and optional rclone upload to Google Drive. Download a backup or unpack a restore copy without touching live files |
| Session summaries | Ask AI what you did on your servers, across your recorded sessions |
| Voice and widget (Android) | Speak a command in English, Hindi or Hinglish; a home-screen widget shows whether each server is healthy |
| Mobile | Extra-keys bar (Esc, Tab, Ctrl, Alt, arrows, Home/End, PgUp/PgDn, ^C ^D ^Z ^L), sticky Ctrl/Alt, a background service that keeps sessions alive, bottom navigation |

## Build the apps

### Fastest: GitHub Actions
Push this folder to a GitHub repo. `.github/workflows/build.yml` builds:
- **Windows**: installer + portable `.exe`
- **Linux**: AppImage + `.deb`
- **Android**: `ZealTerm.apk`

Download them from the run's **Artifacts**. If you push a tag such as `v1.0.0`, they are also attached to a GitHub Release.

### Local
```bash
npm ci
npm run desktop        # run the desktop app
npm run dist:win       # Windows installer -> release/
npm run android:sync   # then open android/ in Android Studio and Run (needs Node 24 for the Capacitor CLI)
```

To install the APK, allow "Install unknown apps" for your browser or file manager.

## Sync server (on your Oracle VM)

**Option A, auto-deploy from GitHub (recommended).** In the repo, open Settings → Secrets and variables → Actions and add:
- Secrets: `ORACLE_HOST` (the VM's IP), `ORACLE_USER` (`ubuntu` or `opc`), `ORACLE_SSH_KEY` (the private key you use to SSH in)
- Variable: `SYNC_DOMAIN`, for example `sync.zealcoder.in` (optional, sets up HTTPS through your existing Caddy or Nginx)

Then run **Actions → Deploy sync server to Oracle → Run workflow**. Every later push that changes `server/` redeploys automatically.

**Option B, by hand on the VM.**
```bash
git clone https://github.com/manavbudhia-dev/termius && cd termius/server
DOMAIN=sync.zealcoder.in bash install.sh
```

The installer adds Docker if it is missing, creates `.env` with a random signup code (printed at the end), and starts the server on `127.0.0.1:8787`. If `DOMAIN` is set, it also adds the site to Caddy or Nginx and gets a certificate. It keeps `data/` and `.env` when re-run.

Before that, point a DNS **A record** for the domain at the VM's public IP. Ports 80 and 443 must be open in the Oracle VCN security list, which they already are if your other sites work.

Then in the app, open **Sync & Teams** and choose **Create account** (enter the signup code). Sign in with the same email and password on your phone. Once your team has joined, set `ALLOW_SIGNUP=false`.

Environment variables: `PORT` (8787), `DATA_DIR` (/data), `ALLOW_SIGNUP` (true), `SIGNUP_CODE` (empty means open signup), `TRUST_PROXY` (`auto` trusts `X-Forwarded-For` only from private addresses; set `true` behind a proxy, which the compose file does).

## Teams workflow
1. The owner creates a team in **Sync & Teams**.
2. The teammate creates an account on the same server and reads out their key fingerprint.
3. The owner chooses **Add member**, enters the teammate's email, and checks that the fingerprint matches.
4. To share an item, edit any host, key, identity, snippet, group or rule and set **Vault** to the team. When a host moves to a team, the app offers to move its credentials too.

## Keyboard shortcuts
| Keys | Action |
|---|---|
| Ctrl+Shift+T | Search hosts |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+Shift+W | Close tab |
| Ctrl+Shift+C / V | Copy / paste (right-click also copies the selection or pastes) |
| Ctrl+Shift+F | Search the terminal |
| Ctrl+Shift+I | AI command |
| Ctrl+Space | Accept autocomplete |
| Ctrl + / Ctrl - | Font size |

## Security model
- **Local vault**: everything is encrypted with a key derived from your master password. Forgetting the password means erasing the device and re-syncing.
- **Sync**: the account password goes through PBKDF2 (600k) to give a master key. One HKDF branch of it encrypts the vault. A separate hash is used to log in, and the server stores only a scrypt hash of that. The server never sees your password or vault contents.
- **Teams**: each team has a random AES key, wrapped for each member with ECDH P-256. Removing a member rotates the key and re-encrypts the team vault.
- **Session sharing**: the key travels only inside the share code (`zt1.…`). The server relays ciphertext.
- **Backups**: *Settings → Export backup* writes **plain JSON** with passwords and private keys in it. Store that file safely.

## Not included
Mosh and serial connections. On Android: Telnet and ssh-agent forwarding, which only work in the desktop app. PuTTY `.ppk` keys need converting to OpenSSH format first (PuTTYgen → Conversions → Export OpenSSH key).

## Project layout
```
app/        shared UI (vanilla JS + xterm.js), built with esbuild into app/dist
core/       Node SSH engine (ssh2): terminal, SFTP, forwards, SOCKS, jump hosts, telnet
desktop/    Electron main + preload
android/    Capacitor project; native SSH plugin in app/src/main/java/.../ZealSshPlugin.java (JSch)
server/     sync / teams / session-share server (Node + ws, Docker)
dev/        browser dev bridge (npm run dev → http://127.0.0.1:5173)
test/       core, UI, multi-device sync and Electron tests
```
