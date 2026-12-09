# Vicecord

A self-hostable chat app with accounts, friends, group chats, persistent messages, themes, profile banners, an admin panel and WebRTC voice rooms.

## Requirements

- Node.js 20 or newer
- VS Code (optional)

## Run locally

1. Open this folder in VS Code.
2. Open a terminal in this folder.
3. Install dependencies:

   ```bash
   npm install
   ```

4. Set the admin setup key before starting the server.

   **Windows PowerShell:**
   ```powershell
   $env:ADMIN_SETUP_KEY="choose-a-long-random-secret"
   npm start
   ```

   **macOS/Linux:**
   ```bash
   ADMIN_SETUP_KEY="choose-a-long-random-secret" npm start
   ```

5. Open http://localhost:3000

6. Create the admin account using the exact username `Cypherj7391` and the same admin setup key in the registration form. Other users can register normally without an admin key.

## Features

- Account creation and login; passwords are hashed with Node's built-in scrypt.
- Persistent accounts, friend requests, groups and messages in `data.json`.
- Public text channels, private DMs between accepted friends, and group channels.
- WebRTC voice chat in public channels and groups. Voice requires microphone permission and localhost or HTTPS.
- Default Lime & Gold theme, Vice Sunset and Ocean presets, custom colours and CSS gradients.
- Editable profile bio, accent colour and banner gradient.
- Admin panel for `Cypherj7391`, with server-side authorization and user ban/unban.

## Important deployment notes

- The app is intended to be run on a trusted local network for development first.
- For access over the internet, deploy behind HTTPS/WSS. Browsers generally require HTTPS for microphone access outside localhost.
- For reliable voice calls across different networks, configure a TURN server. The included public STUN server alone cannot connect every network.
- Set a strong `ADMIN_SETUP_KEY`; do not share it. The admin account is only granted during registration when this key is correct.
- Back up `data.json`. It contains password hashes and account data; do not publish it.
- This starter uses JSON-file persistence and is best for a small private server, not a large public service. Add rate limiting, moderation workflows, database backups and a production database before public launch.
