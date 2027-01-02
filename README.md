# ♞ NovaChess

A chess web app in the spirit of chess.com — dark theme, responsive (works on
desktop and phones). Play against **Stockfish 17.1**, a **friend online**, and
review your games with a live **engine evaluation**.

## Run it

```bash
node server.js          # then open http://localhost:8734
```

The server serves the site, hosts the online-play rooms (WebSocket) and the
account database (JSON file in `data/`).

### Free Cloudflare deployment

`wrangler.toml` defines a Cloudflare Worker and a Durable Object. Accounts, sessions,
Elo history and online rooms are persisted in Durable Object storage; clocks use
Durable Object alarms and WebSockets use the hibernation API. No paid server or disk
is required. Cloudflare free-plan usage limits still apply.

1. Run `npm install`.
2. Run `npx wrangler login` and sign in to Cloudflare.
3. Run `npx wrangler deploy` (or `npm run deploy`). The site is served from the
   resulting `novachess.<account>.workers.dev` URL.
4. For local Cloudflare testing, run `npm run dev:cloudflare` and open
   `http://localhost:8734`.

The hosted database starts fresh; local accounts in `data/db.json` are not uploaded.
Do not commit `data/db.json`, since it contains private account data. The
`.assetsignore` file ensures that account data, server source, tests and configuration
files are not published as static assets.

### Playing a friend online

1. From the front page choose **Play a Friend**, pick a time control
   (1 min · 3+2 · 10 min) and your color, press **Create Game**
2. Send the shown link (or the 5-letter code) to your friend
3. They open the link and the game starts instantly

The link points at *your* machine, so your friend must be able to reach it —
same Wi-Fi/LAN works if you share your LAN address, or run the app on any
reachable host. Every move is validated by the server; the server also owns
the clocks, resignation, draw offers and rematches. If your connection drops,
the page reconnects and resumes the game automatically.

## Features

**Front page** — the landing view: hero, quick-start buttons and feature
cards. Reachable any time by clicking the NovaChess logo/name in the top bar.

**vs Computer**
- Drag pieces or click-to-move (touch supported), full official rules
  (castling, en passant, promotion, all draw rules) via chess.js
- Stockfish levels: Beginner ≈ 400, Intermediate ≈ 1200, Advanced ≈ 2000 ELO
- **Timed play**: pick No clock, 1 min, 3+2 or 10 min — the bot's thinking
  time is charged to its clock, and either side can lose on time
- Human-like bot: it pauses to think, longer in complicated positions and
  longer at lower levels; in time trouble (under 25% of its clock) it
  blunders more and searches shallower
- **Bot games are rated**: win, lose or draw against the computer adjusts
  your Elo against the bot's rating (K=32) — a draw vs a stronger bot
  gains, vs a weaker one loses
- Highlights for legal moves, last move, check and hints; move list,
  captured pieces, undo, synthesized sounds

**Online (Play a Friend)**
- Server-authoritative live play with shareable links and reconnect support
- Player strips show your **username** (and your opponent's name online),
  not a generic "You"
- Time controls with increments; resign, draw offer/decline, rematch with
  swapped colors
- **Premoves**: queue one move while your opponent (friend or the computer) is
  thinking, see its arrow, and have it play automatically when legal; it cancels
  if the position changes and is cleared by a new game
- Join a friend by shared link, `?g=CODE` link, or by typing the 5-character code
- Pressing **New Game** during a live game loses it by abandonment

**Accounts (optional — guests can play everything)**
- Sign up / log in (passwords hashed with scrypt locally and PBKDF2 on Cloudflare; sessions persist)
- Elo rating (K=32, start 1200) for online games; guests are unrated
- Profile page: rating, W/L/D record, full game history with rating changes,
  expandable move lists and a per-game **Analyze** button
- **Profile customization**: write a short bio, pick from 8 avatar colors
  and **upload a profile picture** from Edit profile or by clicking your
  profile photo; images are cropped, resized, stored server-side and shown in
  the header, profile and during games, with visible upload/save errors
- Game-over dialogs show your rating change

**Game analysis (chess.com-style game review)**
- Open from the game-over modal or your profile history
- On open, every position is reviewed by Stockfish (MultiPV 2, full
  strength) with a progress bar, then each move is classified:
  **Brilliant !!**, **Great find**, **Best ★**, **Excellent ✓**,
  **Good**, **Book 📖**, **Inaccuracy ?!**, **Mistake ?**, **Blunder ??**
  or **Forced** — shown as colored badges next to each move in the list
- **Chess.com-style stickers**: an animated classification sticker appears on
  the destination square, with sticker icons in the move-list badges, review
  summary and verdict banner
- Verdict banner under the board: the move's classification and, for
  mistakes, what the best move was
- Per-side **accuracy %** (chess.com-style win% formula) with a count of
  each classification, in a review summary panel
- **Opening detection**: the review summary names the opening (e.g. "Ruy
  Lopez — Morphy Defense") and the status bar shows it per position as
  you navigate
- Step through the game (⏮ ◀ ▶ ⏭, or click any move in the list)
- Live Stockfish evaluation bar next to the board (+/− pawns or #mate)
- Best-move suggestion highlighted on the board with its SAN
- Evaluations come from the review itself, so jumping around is instant

**Board drawing (chess.com-style arrows)**
- **Right-click and drag** to draw a solid block arrow with a big head;
  **right-click** a square to highlight it with a circle. Draw the same
  shape again to erase it.
- Knight-move arrows render as an **L-shaped arrow** (long leg, turn,
  arrowhead into the target), exactly like chess.com
- Modifier keys pick the color, exactly like chess.com: plain = yellow,
  **Ctrl** = red, **Shift** = green, **Alt** = blue
- On touch screens, press and hold ~0.5 s, then drag to draw
- Any left click, any move, or switching position clears the drawings

**Appearance settings (⚙ in the top bar or the front page)**
- 7 board themes (Green, Brown, Blue, Purple, Pink, Wood, Gray)
- 6 piece designs (Classic, Staunton, Merida, Alpha, Leipzig, Fantasy)
- Sound on/off; everything is remembered between visits
- Piece art © Colin M.L. Burnett and the Lichess project (GPL/CC pieces)

## Layout

```
index.html          front page, board, modals (setup, auth, draw, promo, game over)
css/style.css       dark theme, responsive layout
js/app.js           board UI + game flow (local, online, analysis modes)
js/online.js        WebSocket client: create/join/reconnect
js/account.js       accounts: auth modal, header chip, profile page
js/analysis.js      replay + evaluation + best-move hints
js/engine.js        Stockfish worker wrapper (shared by play & analysis)
js/settings.js      board theme / piece set / sound settings (localStorage)
js/sounds.js        WebAudio sound effects
gamedb.js           local Node server: users, sessions, Elo, game history (data/db.json)
server.js           local Node static files + game server (ws) + account API (http)
worker/index.js     Cloudflare Worker + Durable Object game/account server
worker/db.js        Cloudflare-compatible accounts, sessions, Elo and history
wrangler.toml       Cloudflare Worker, assets and Durable Object configuration
.assetsignore       keeps private files out of the published static assets
vendor/…            chess.js 1.4, Stockfish 17.1 Lite (wasm)
pieces/<set>/*.svg  6 piece sets (cburnett, staunty, merida, alpha, leipzig, fantasy)
test-rules.mjs      30 rule checks
test-server.mjs     34 online-protocol checks (rooms, clocks, resign/draw/rematch)
test-accounts.mjs   46 account/Elo/history/profile checks
```

## Tests

```bash
node test-rules.mjs      # needs no server
node test-server.mjs     # starts against a server on :8735
node test-accounts.mjs   # against a server on :8736
```

To test the Cloudflare backend instead, run `npx wrangler dev --local --port 8735`
(or `:8736` for the account suite) before those two server-dependent commands.

The UI is verified end-to-end with headless Chrome (puppeteer): setup and
front-page flows, click & drag moves, engine replies at all levels, promotion
and checkmate modals, captured trays, responsive layouts, a two-browser online
suite (create → join via link → live moves → clocks → draw → resign → rematch),
abandon-on-new-game, sign-up/log-in/rated-game/profile/analyze, the analysis
replay with evaluation bar and best-move hints, board drawing, the appearance
settings (theme/pieces/sound + persistence), profile customization
(bio + avatar color, with cancel handling), and timed play vs the computer
(clocks, increments, both kinds of time-out, thinking pauses and time-trouble
blunders). No console errors.
