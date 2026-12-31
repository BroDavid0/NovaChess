// Settings: board theme, piece set and sound. Persisted in localStorage.
import { sounds } from './sounds.js';

export const BOARD_THEMES = {
  green:  { name: 'Green',  light: '#ebecd0', dark: '#739552' },
  brown:  { name: 'Brown',  light: '#f0d9b5', dark: '#b58863' },
  blue:   { name: 'Blue',   light: '#dee3e6', dark: '#788a94' },
  purple: { name: 'Purple', light: '#e6e4f0', dark: '#7e8ab5' },
  pink:   { name: 'Pink',   light: '#f2e8e6', dark: '#b56b6b' },
  wood:   { name: 'Wood',   light: '#d7bc93', dark: '#a4703e' },
  gray:   { name: 'Gray',   light: '#e0e0e2', dark: '#8b8f94' },
};

export const PIECE_SETS = [
  { id: 'cburnett', name: 'Classic' },
  { id: 'staunty',  name: 'Staunton' },
  { id: 'merida',   name: 'Merida' },
  { id: 'alpha',    name: 'Alpha' },
  { id: 'leipzig',  name: 'Leipzig' },
  { id: 'fantasy',  name: 'Fantasy' },
];

const KEY = 'novachess-settings';

export const settings = {
  boardTheme: 'green',
  pieceSet: 'cburnett',
  sound: true,

  load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s) {
        if (BOARD_THEMES[s.boardTheme]) this.boardTheme = s.boardTheme;
        if (PIECE_SETS.some((p) => p.id === s.pieceSet)) this.pieceSet = s.pieceSet;
        if (typeof s.sound === 'boolean') this.sound = s.sound;
      }
    } catch { /* fresh start */ }
    this.apply();
  },

  save() {
    localStorage.setItem(KEY, JSON.stringify({
      boardTheme: this.boardTheme,
      pieceSet: this.pieceSet,
      sound: this.sound,
    }));
  },

  apply() {
    const t = BOARD_THEMES[this.boardTheme];
    const root = document.documentElement.style;
    root.setProperty('--light-sq', t.light);
    root.setProperty('--dark-sq', t.dark);
    sounds.enabled = this.sound;
  },

  pieceUrl(name) { // name like 'wQ' or 'bP'
    return `pieces/${this.pieceSet}/${name}.svg`;
  },

  /* ---------- settings view ---------- */
  renderView() {
    const $ = (id) => document.getElementById(id);
    // board themes
    const themeBox = $('theme-grid');
    themeBox.innerHTML = '';
    for (const [id, t] of Object.entries(BOARD_THEMES)) {
      const el = document.createElement('button');
      el.className = 'swatch' + (settings.boardTheme === id ? ' selected' : '');
      el.title = t.name;
      el.innerHTML = `<span class="swatch-board" style="background:
        linear-gradient(135deg, ${t.light} 0 50%, ${t.dark} 50% 100%)"></span>
        <span class="swatch-name">${t.name}</span>`;
      el.addEventListener('click', () => {
        settings.boardTheme = id;
        settings.apply();
        settings.save();
        settings.renderView();
      });
      themeBox.appendChild(el);
    }
    // piece sets
    const pieceBox = $('piece-grid');
    pieceBox.innerHTML = '';
    for (const p of PIECE_SETS) {
      const el = document.createElement('button');
      el.className = 'piece-option' + (settings.pieceSet === p.id ? ' selected' : '');
      el.title = p.name;
      el.innerHTML = `
        <span class="piece-sample" style="background: var(--dark-sq)">
          <img src="pieces/${p.id}/wN.svg" alt=""><img src="pieces/${p.id}/bQ.svg" alt="">
        </span>
        <span class="swatch-name">${p.name}</span>`;
      el.addEventListener('click', () => {
        settings.pieceSet = p.id;
        settings.apply();
        settings.save();
        settings.renderView();
        // re-render the board with the new pieces
        document.dispatchEvent(new CustomEvent('novachess:appearance-changed'));
      });
      pieceBox.appendChild(el);
    }
    // sound
    const soundBtn = $('sound-toggle');
    soundBtn.classList.toggle('on', settings.sound);
    soundBtn.textContent = settings.sound ? '🔊 Sounds on' : '🔇 Sounds off';
  },
};

export function initSettings() {
  settings.load();
  const $ = (id) => document.getElementById(id);
  $('btn-settings').addEventListener('click', () => {
    settings.renderView();
    $('settings-view').classList.remove('hidden');
  });
  $('btn-settings-close').addEventListener('click', () => $('settings-view').classList.add('hidden'));
  $('btn-home-settings').addEventListener('click', () => {
    $('home-view').classList.add('hidden');
    settings.renderView();
    $('settings-view').classList.remove('hidden');
  });
  $('sound-toggle').addEventListener('click', () => {
    settings.sound = !settings.sound;
    settings.apply();
    settings.save();
    settings.renderView();
  });
}
