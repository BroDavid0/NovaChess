// Online play client: WebSocket connection to the NovaChess server.
// Owns the socket, reconnection and session persistence; the game state
// itself lives in app.js's chess.js mirror, driven by server messages.

const SS_KEY = 'novachess-session';

export const online = {
  ws: null,
  id: null,
  token: null,
  myColor: null,
  connected: false,
  inRoom: false,
  left: false,          // user intentionally left / started another mode
  handlers: {},
  reconnectTimer: null,
  queue: [],            // messages waiting for the socket to open
  attempts: 0,          // failed connect attempts (reset on manual connect)
  authToken: null,      // account session token (null = guest)

  setHandlers(h) { this.handlers = h; },

  url() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}`;
  },

  connect() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    this.left = false;
    this.attempts = 0;
    const ws = new WebSocket(this.url());
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.attempts = 0;
      this.fire('open');
      // flush anything queued while connecting
      const q = this.queue;
      this.queue = [];
      for (const m of q) this.send(m);
      // resume an existing session if any
      const s = this.loadSession();
      if (s && !this.left) this.rejoin(s.id, s.token);
    };

    ws.onclose = () => {
      this.connected = false;
      this.queue = [];
      this.fire('close');
      if (!this.left && this.attempts < 6) {
        this.attempts++;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this.connect(), 1500);
      }
    };

    ws.onerror = () => { /* onclose will follow */ };

    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.dispatch(msg);
    };
  },

  dispatch(msg) {
    const h = this.handlers;
    switch (msg.t) {
      case 'created':
        this.id = msg.id; this.token = msg.token; this.myColor = msg.color; this.inRoom = true;
        this.saveSession();
        h.onCreated?.(msg);
        break;
      case 'start':
        this.id = msg.id; this.myColor = msg.color;
        if (msg.token) this.token = msg.token; // joiners learn their token here
        this.inRoom = true;
        this.saveSession();
        h.onStart?.(msg);
        break;
      case 'move': h.onMove?.(msg); break;
      case 'clock': h.onClock?.(msg); break;
      case 'gameover':
        h.onGameOver?.(msg);
        break;
      case 'draw-offer': h.onDrawOffer?.(msg); break;
      case 'draw-pending': h.onDrawPending?.(); break;
      case 'draw-declined': h.onDrawDeclined?.(); break;
      case 'rematch-offer': h.onRematchOffer?.(); break;
      case 'rematch-pending': h.onRematchPending?.(); break;
      case 'peer-left': h.onPeerLeft?.(); break;
      case 'peer-back': h.onPeerBack?.(); break;
      case 'error': h.onError?.(msg); break;
      case 'pong': break;
      default: break;
    }
  },

  fire(name) { this.handlers['on' + name[0].toUpperCase() + name.slice(1)]?.(); },

  send(obj) {
    if (!this.ws) return false;
    if (this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    if (this.ws.readyState === 0 && !this.left) {
      this.queue.push(obj); // will be sent when the socket opens
      return true;
    }
    return false;
  },

  createGame(tc, colorPref) {
    this.left = false;
    if (!this.connected) this.connect();
    return this.send({ t: 'create', tc, color: colorPref, auth: this.authToken });
  },

  join(id) {
    this.left = false;
    if (!this.connected) this.connect();
    return this.send({ t: 'join', id, auth: this.authToken });
  },

  rejoin(id, token) {
    return this.send({ t: 'rejoin', id, token, auth: this.authToken });
  },

  sendMove(from, to, promotion) {
    return this.send({ t: 'move', token: this.token, from, to, promotion: promotion || undefined });
  },

  resign() { return this.send({ t: 'resign', token: this.token }); },
  abandon() { return this.send({ t: 'abandon', token: this.token }); },
  drawOffer() { return this.send({ t: 'draw-offer', token: this.token }); },
  drawAccept() { return this.send({ t: 'draw-accept', token: this.token }); },
  drawDecline() { return this.send({ t: 'draw-decline', token: this.token }); },
  rematch() { return this.send({ t: 'rematch', token: this.token }); },

  leave() {
    this.left = true;
    clearTimeout(this.reconnectTimer);
    this.send({ t: 'leave' });
    this.id = null; this.token = null; this.myColor = null; this.inRoom = false;
    sessionStorage.removeItem(SS_KEY);
  },

  saveSession() {
    if (this.id && this.token) sessionStorage.setItem(SS_KEY, JSON.stringify({ id: this.id, token: this.token }));
  },

  loadSession() {
    try { return JSON.parse(sessionStorage.getItem(SS_KEY)); } catch { return null; }
  },

  clearSession() { sessionStorage.removeItem(SS_KEY); },
};
