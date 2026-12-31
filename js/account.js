// Accounts: signup/login (HTTP API), header UI, auth modal and profile page.
import { analysis } from './analysis.js';

const $ = (id) => document.getElementById(id);

/* ================= avatar gradients ================= */
const AVATARS = {
  violet: 'linear-gradient(135deg, #8f6bff, #3f8cff)',
  green:  'linear-gradient(135deg, #6bbf47, #3e8f2f)',
  red:    'linear-gradient(135deg, #e05555, #b53030)',
  blue:   'linear-gradient(135deg, #4f8cff, #2f5fc4)',
  orange: 'linear-gradient(135deg, #e8964c, #d4692a)',
  pink:   'linear-gradient(135deg, #d66ba6, #b0447f)',
  gray:   'linear-gradient(135deg, #9aa3b2, #626b7a)',
  teal:   'linear-gradient(135deg, #3fb8af, #25837c)',
};

export function avatarStyle(user) {
  return AVATARS[user?.avatarColor] || AVATARS.violet;
}

// avatar content: uploaded picture if set, else the username's first letter
function avatarInner(user) {
  return user?.avatar
    ? `<img src="${user.avatar}" alt="">`
    : escapeHtml((user?.username || '?')[0].toUpperCase());
}

/* ================= account state ================= */
export const account = {
  token: localStorage.getItem('novachess-token') || null,
  user: null, // { username, rating, createdAt }
  onChange: null, // hook set by app.js (updates the ws auth token etc.)

  headers() {
    return this.token ? { Authorization: 'Bearer ' + this.token } : {};
  },

  async restore() {
    if (!this.token) { this.renderHeader(); return null; }
    try {
      const r = await fetch('/api/me', { headers: this.headers() });
      if (r.ok) this.user = (await r.json()).user;
      else { this.token = null; localStorage.removeItem('novachess-token'); }
    } catch { /* server unreachable */ }
    this.renderHeader();
    return this.user;
  },

  async req(url, body) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...this.headers() },
        body: JSON.stringify(body || {}),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { error: data.error || 'Request failed' };
      return data;
    } catch {
      return { error: 'Could not reach the server. Please try again.' };
    }
  },

  async signup(username, password) {
    const r = await this.req('/api/signup', { username, password });
    if (!r.error) this.applyAuth(r);
    return r;
  },

  async login(username, password) {
    const r = await this.req('/api/login', { username, password });
    if (!r.error) this.applyAuth(r);
    return r;
  },

  async logout() {
    try { await this.req('/api/logout', { token: this.token }); } catch { /* ignore */ }
    this.token = null;
    this.user = null;
    localStorage.removeItem('novachess-token');
    this.applyAuth({ token: null, user: null });
  },

  applyAuth(data) {
    if (data.token) {
      this.token = data.token;
      localStorage.setItem('novachess-token', this.token);
    } else if (data.token === null) {
      this.token = null;
    }
    if (data.user !== undefined) this.user = data.user;
    this.renderHeader();
    this.onChange?.(this.user);
  },

  /* ================= header ================= */
  renderHeader() {
    const area = $('account-area');
    if (!area) return;
    if (this.user) {
      area.innerHTML = `
        <button id="btn-profile" class="btn account-chip" title="Open profile">
          <span class="account-avatar" style="background:${avatarStyle(this.user)}">${avatarInner(this.user)}</span>
          <span class="account-name">${this.user.username}</span>
          <span class="account-rating">${Math.round(this.user.rating)}</span>
        </button>
        <button id="btn-logout" class="btn" title="Log out">Log out</button>`;
      $('btn-profile').addEventListener('click', () => openProfile(this.user.username));
      $('btn-logout').addEventListener('click', async () => {
        await this.logout();
        closeProfile();
      });
    } else {
      area.innerHTML = `
        <button id="btn-login" class="btn">Log in</button>
        <button id="btn-signup" class="btn btn-primary">Sign up</button>`;
      $('btn-login').addEventListener('click', () => this.openAuthModal('login'));
      $('btn-signup').addEventListener('click', () => this.openAuthModal('signup'));
    }
  },

  /* ================= auth modal ================= */
  authMode: 'login',

  openAuthModal(mode) {
    this.authMode = mode || 'login';
    switchAuthTab(this.authMode);
    $('auth-error').textContent = '';
    $('auth-username').value = '';
    $('auth-password').value = '';
    $('auth-modal').classList.remove('hidden');
  },

  async submitAuth() {
    const username = $('auth-username').value.trim();
    const password = $('auth-password').value;
    const errEl = $('auth-error');
    errEl.textContent = '';
    const btn = $('btn-auth-submit');
    btn.disabled = true;
    const r = this.authMode === 'signup'
      ? await this.signup(username, password)
      : await this.login(username, password);
    btn.disabled = false;
    if (r.error) { errEl.textContent = r.error; return; }
    $('auth-modal').classList.add('hidden');
    if (this.user) openProfile(this.user.username);
  },
}

function switchAuthTab(mode) {
  account.authMode = mode;
  document.querySelectorAll('#auth-modal .tab-btn').forEach((b) => {
    b.classList.toggle('selected', b.dataset.auth === mode);
  });
  $('auth-title').textContent = mode === 'signup' ? 'Create account' : 'Welcome back';
  $('btn-auth-submit').textContent = mode === 'signup' ? 'Sign up' : 'Log in';
}

/* ================= profile page ================= */
function fmtDate(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function sanMoves(uciList) {
  // convert stored uci moves to a readable string using a fresh board
  // (imported lazily to keep this module independent of chess.js)
  return import('../vendor/chess.js').then(({ Chess }) => {
    const g = new Chess();
    for (const uci of uciList) {
      const mv = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
      if (uci[4]) mv.promotion = uci[4];
      try { g.move(mv); } catch { break; }
    }
    return g.history().join(' ');
  });
}

export async function openProfile(username) {
  const view = $('profile-view');
  $('profile-body').innerHTML = '<p class="profile-loading">Loading profile…</p>';
  view.classList.remove('hidden');
  let data;
  try {
    const r = await fetch('/api/profile/' + encodeURIComponent(username));
    data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Not found');
  } catch (e) {
    $('profile-body').innerHTML = '<p class="profile-loading">⚠ ' + e.message + '</p>';
    return;
  }
  const { user, record, games } = data;
  const mine = account.user && account.user.username.toLowerCase() === user.username.toLowerCase();
  const total = record.wins + record.losses + record.draws;
  const winRate = total ? Math.round((record.wins / total) * 100) : 0;
  const joinDate = new Date(user.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  let gamesHtml = '';
  if (!games.length) {
    gamesHtml = '<p class="profile-loading">No rated games yet — play a friend online!</p>';
  } else {
    gamesHtml = games.map((g) => {
      const iAmWhite = (g.white || '').toLowerCase() === user.username.toLowerCase();
      const opponent = iAmWhite ? (g.black || 'Guest') : (g.white || 'Guest');
      const result = g.result === null ? 'draw'
        : g.result === (iAmWhite ? 'w' : 'b') ? 'win' : 'loss';
      const resultClass = result === 'win' ? 'good' : result === 'loss' ? 'alert' : '';
      const resultLabel = result === 'win' ? 'Win' : result === 'loss' ? 'Loss' : 'Draw';
      const eloTxt = g.myElo
        ? `<span class="profile-elo ${g.myElo.delta >= 0 ? 'good' : 'alert'}">${g.myElo.delta >= 0 ? '+' : ''}${g.myElo.delta} → ${g.myElo.after}</span>`
        : '';
      const moveCount = Math.ceil((g.moves || []).length / 2);
      return `
        <div class="profile-game" data-game="${g.id}">
          <div class="profile-game-row">
            <span class="result-badge result-${result}">${resultLabel}</span>
            <span class="pg-opp">vs <b>${opponent}</b>${iAmWhite ? ' ♔' : ' ♚'}</span>
            <span class="pg-meta">${g.tc} · ${moveCount} moves · ${fmtDate(g.endedAt)}</span>
            ${eloTxt}
            <span class="pg-reason">${(g.reason || '').replace(/-/g, ' ')}</span>
            <button class="btn pg-analyze" data-game="${g.id}">🔍 Analyze</button>
          </div>
          <div class="profile-game-moves hidden"></div>
        </div>`;
    }).join('');
  }

  const bioHtml = user.bio
    ? `<p class="profile-bio">${escapeHtml(user.bio)}</p>`
    : `<p class="profile-bio empty">${mine ? 'Add a short bio in Edit profile…' : ''}</p>`;

  $('profile-body').innerHTML = `
    <div class="profile-head">
      ${mine ? `
      <button type="button" id="btn-change-avatar" class="profile-avatar-ring avatar-edit-btn" style="background:${avatarStyle(user)}" title="Change profile picture">
        <span class="profile-avatar">${avatarInner(user)}</span>
        <span class="avatar-camera" aria-hidden="true">📷</span>
      </button>` : `
      <div class="profile-avatar-ring" style="background:${avatarStyle(user)}">
        <span class="profile-avatar">${avatarInner(user)}</span>
      </div>`}
      <div class="profile-id">
        <div class="profile-name-row">
          <h1 class="profile-name">${user.username}</h1>
          <span class="profile-badge">Elo ${Math.round(user.rating)}</span>
        </div>
        <p class="profile-sub">Member since ${joinDate}</p>
        ${bioHtml}
      </div>
      <div class="profile-side">
        <div class="profile-stats">
          <div class="stat"><span class="stat-num">${record.wins}</span><span class="stat-label">Wins</span></div>
          <div class="stat"><span class="stat-num">${record.losses}</span><span class="stat-label">Losses</span></div>
          <div class="stat"><span class="stat-num">${record.draws}</span><span class="stat-label">Draws</span></div>
          <div class="stat"><span class="stat-num">${winRate}%</span><span class="stat-label">Win rate</span></div>
        </div>
        ${mine ? '<button id="btn-edit-profile" class="btn btn-primary">✏️ Edit profile</button>' : ''}
      </div>
    </div>
    <h2 class="panel-title" style="margin-top:22px;">Game history</h2>
    <div class="profile-games">${gamesHtml}</div>`;

  if (mine) {
    $('btn-edit-profile').addEventListener('click', () => openEditProfile(user));
    $('btn-change-avatar').addEventListener('click', () => openEditProfile(user));
  }

  // analyze button per game (stops the row's expand toggle)
  view.querySelectorAll('.pg-analyze').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const game = games.find((g) => g.id === btn.dataset.game);
      closeProfile();
      if (game && game.moves) analysis.open(game.moves, 'w');
    });
  });

  // expandable move lists
  view.querySelectorAll('.profile-game').forEach((el) => {
    el.addEventListener('click', async () => {
      const movesEl = el.querySelector('.profile-game-moves');
      if (!movesEl.classList.contains('hidden')) {
        movesEl.classList.add('hidden');
        return;
      }
      if (!movesEl.dataset.loaded) {
        const game = games.find((g) => g.id === el.dataset.game);
        movesEl.textContent = await sanMoves(game ? game.moves : []);
        movesEl.dataset.loaded = '1';
      }
      movesEl.classList.remove('hidden');
    });
  });
}

export function closeProfile() {
  $('profile-view').classList.add('hidden');
}

/* ================= helpers ================= */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ================= profile customization ================= */
function setEditError(message) {
  const el = $('edit-profile-error');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('hidden', !message);
}

function openEditProfile(user) {
  setEditError('');
  $('edit-bio').value = user.bio || '';
  window.__novaEditAvatar = user.avatarColor || 'violet';
  window.__novaEditAvatarPic = undefined; // undefined = unchanged, null = removed
  const box = $('edit-avatar-colors');
  box.innerHTML = '';
  for (const [name, grad] of Object.entries(AVATARS)) {
    const el = document.createElement('button');
    el.className = 'avatar-swatch' + (name === (user.avatarColor || 'violet') ? ' selected' : '');
    el.style.background = grad;
    el.title = name;
    el.addEventListener('click', () => {
      window.__novaEditAvatar = name;
      box.querySelectorAll('.avatar-swatch').forEach((b) => b.classList.remove('selected'));
      el.classList.add('selected');
    });
    box.appendChild(el);
  }
  renderAvatarPreview(user.avatar || '');
  $('edit-avatar-file').value = '';
  $('edit-profile-modal').classList.remove('hidden');
}

function renderAvatarPreview(pic) {
  const el = $('edit-avatar-preview');
  if (pic) {
    el.innerHTML = `<img src="${pic}" alt="">`;
    el.classList.add('has-pic');
  } else {
    el.innerHTML = '—';
    el.classList.remove('has-pic');
  }
}

async function saveProfileEdits() {
  setEditError('');
  const body = {
    bio: $('edit-bio').value,
    avatarColor: window.__novaEditAvatar,
  };
  if (window.__novaEditAvatarPic !== undefined) body.avatar = window.__novaEditAvatarPic;
  const saveBtn = $('btn-edit-save');
  saveBtn.disabled = true;
  const r = await account.req('/api/profile/update', body);
  saveBtn.disabled = false;
  if (r.error) {
    setEditError(r.error);
    return;
  }
  account.user = { ...account.user, ...r.user };
  account.renderHeader();
  $('edit-profile-modal').classList.add('hidden');
  openProfile(account.user.username); // refresh the page
}

/* ================= boot ================= */
export function initAccount() {
  account.renderHeader();
  // auth modal wiring
  document.querySelectorAll('#auth-modal .tab-btn').forEach((b) => {
    b.addEventListener('click', () => switchAuthTab(b.dataset.auth));
  });
  $('btn-auth-submit').addEventListener('click', () => account.submitAuth());
  $('btn-auth-close').addEventListener('click', () => $('auth-modal').classList.add('hidden'));
  $('auth-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') account.submitAuth(); });
  $('auth-username').addEventListener('keydown', (e) => { if (e.key === 'Enter') account.submitAuth(); });
  $('btn-profile-close').addEventListener('click', closeProfile);
  // edit profile modal
  $('btn-edit-save').addEventListener('click', () => saveProfileEdits());
  $('btn-edit-cancel').addEventListener('click', () => $('edit-profile-modal').classList.add('hidden'));
  // profile picture: upload (downscaled to 96x96) or remove
  $('edit-avatar-file').addEventListener('change', (e) => {
    setEditError('');
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setEditError('Please choose an image file.');
      e.target.value = '';
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setEditError('That picture is too large. Choose one under 15 MB.');
      e.target.value = '';
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = 96;
        const s = Math.min(img.width, img.height);
        c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 96, 96);
        window.__novaEditAvatarPic = c.toDataURL('image/png');
        renderAvatarPreview(window.__novaEditAvatarPic);
      } catch {
        setEditError('That picture could not be processed. Try another image.');
      }
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => {
      URL.revokeObjectURL(img.src);
      setEditError('That picture could not be read. Try another image.');
    };
    img.src = URL.createObjectURL(file);
  });
  $('btn-avatar-remove').addEventListener('click', () => {
    window.__novaEditAvatarPic = null;
    renderAvatarPreview('');
  });
  // restore session (updates header when done)
  account.restore();
}
