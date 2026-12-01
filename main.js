// StratOverlay main process: creates the window, registers hotkeys, loads strat files.
const { app, BrowserWindow, globalShortcut, ipcMain, dialog, screen, clipboard, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
let mode = 'overlay'; // 'overlay' (see-through, always on top) or 'window' (fullscreen strat, no overlay)

// Strats live in two places: the ones shipped with the app, and the user's own folder.
// Bundled strats can sit in ./strats or ../strats next to the app (both are optional).
const bundledStratsDirs = [path.join(__dirname, 'strats'), path.join(__dirname, '..', 'strats')];
// Where your own strats are saved: a strats folder next to the app if there is one,
// otherwise the app's own data folder.
const appDataStratsDir = () => path.join(app.getPath('userData'), 'strats');
const userStratsDir = () => bundledStratsDirs.find(d => fs.existsSync(d)) || appDataStratsDir();

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; }
}
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}

// One window for everything. Overlay mode = small, see-through, always on top.
// Fullscreen mode = the same window stretched over the screen with a solid background.
// (Mac's own green-button fullscreen doesn't work well with see-through windows, so we don't use it.)
let collapsed = false;

function createWindow() {
  const settings = loadSettings();
  collapsed = !!settings.collapsed;

  win = new BrowserWindow({
    ...(settings.overlayBounds || defaultBounds()),
    minWidth: 260,
    minHeight: 40,
    frame: false,
    transparent: true,
    hasShadow: false,
    title: 'StratOverlay',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => applyMode());

  // Remember where you dragged the overlay to (and its size when not collapsed).
  const remember = () => {
    if (!win || win.isDestroyed() || mode !== 'overlay') return;
    const b = win.getBounds();
    const prev = loadSettings().overlayBounds || b;
    saveSettings({ overlayBounds: collapsed ? { ...b, height: prev.height } : b });
  };
  win.on('moved', remember);
  win.on('resized', remember);
  win.on('closed', () => { win = null; });
}

function applyMode() {
  if (!win || win.isDestroyed()) return;
  const settings = loadSettings();
  if (mode === 'overlay') {
    // 'screen-saver' level + visibleOnFullScreen lets it float above fullscreen Roblox on Mac.
    win.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const b = settings.overlayBounds || defaultBounds();
    win.setBounds(collapsed && settings.collapsedHeight ? { ...b, height: settings.collapsedHeight } : b);
  } else {
    win.setAlwaysOnTop(false);
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(false);
    const display = screen.getDisplayMatching(win.getBounds());
    win.setBounds(display.workArea);
    win.focus();
  }
  win.webContents.send('mode', { mode, collapsed });
}

function defaultBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  return { width: 380, height: 560, x: workArea.x + workArea.width - 400, y: workArea.y + 60 };
}

function switchMode() {
  if (mode === 'overlay' && win) {
    const b = win.getBounds();
    const prev = loadSettings().overlayBounds || b;
    saveSettings({ overlayBounds: collapsed ? { ...b, height: prev.height } : b });
  }
  mode = mode === 'overlay' ? 'window' : 'overlay';
  saveSettings({ mode });
  applyMode();
}

// Collapse the overlay to a small bar (renderer tells us how tall the bar is).
function setCollapsed(value, barHeight) {
  collapsed = value;
  saveSettings({ collapsed, ...(barHeight ? { collapsedHeight: barHeight } : {}) });
  if (mode === 'overlay') applyMode();
}

// ---- Pop-up window: shows a guide or the placement map big, on top of the game ----
let popup = null, popupUrl = null;
function closePopup() {
  if (popup && !popup.isDestroyed()) popup.close();
  popup = null; popupUrl = null;
}
// Opens the image in its own window (or closes it when the same image is already open).
function togglePopup({ url, title, width, height }) {
  if (popup && !popup.isDestroyed() && popupUrl === url) { closePopup(); return false; }
  closePopup();
  if (!url) return false;
  const area = screen.getDisplayMatching(win ? win.getBounds() : screen.getPrimaryDisplay().bounds).workArea;
  const barH = 34;
  const maxW = Math.round(area.width * 0.85), maxH = Math.round(area.height * 0.85) - barH;
  const scale = Math.min(maxW / (width || maxW), maxH / (height || maxH), 1.5);
  const w = Math.max(320, Math.round((width || maxW) * scale)), h = Math.max(200, Math.round((height || maxH) * scale) + barH);
  popup = new BrowserWindow({
    width: w, height: h,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, resizable: true, hasShadow: true, show: false, skipTaskbar: true,
    backgroundColor: '#15171c', title: title || 'StratOverlay', acceptFirstMouse: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  popupUrl = url;
  popup.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  popup.loadFile(path.join(__dirname, 'renderer', 'popup.html'), { query: { src: url, title: title || '' } });
  // showInactive keeps the game focused, so your keys keep going to Roblox.
  popup.once('ready-to-show', () => popup && popup.showInactive());
  const me = popup;
  popup.on('closed', () => { if (popup === me) { popup = null; popupUrl = null; } });
  return true;
}
ipcMain.handle('toggle-popup', (_e, info) => togglePopup(info || {}));
ipcMain.handle('close-popup', () => closePopup());

function send(action) { if (win && !win.isDestroyed()) win.webContents.send('hotkey', action); }

// Hotkeys work everywhere, even while Roblox has focus. You can change them under Settings → Hotkeys.
const DEFAULT_HOTKEYS = {
  next: 'Alt+Right', prev: 'Alt+Left', first: 'Alt+Up', toggleMap: 'Alt+M',
  switchMode: 'Alt+O', toggleCollapse: 'Alt+C', hide: 'Alt+H', toggleGuide: 'Alt+G', popMap: 'Alt+P',
};
const HOTKEY_ACTIONS = {
  next: () => send('next'),
  prev: () => send('prev'),
  first: () => send('first'),
  toggleMap: () => send('toggleMap'),
  switchMode: () => switchMode(),
  toggleCollapse: () => send('toggleCollapse'),
  toggleGuide: () => send('toggleGuide'),
  popMap: () => send('popMap'),
  hide: () => { if (!win) return; win.isVisible() ? win.hide() : win.showInactive(); },
};
const currentHotkeys = () => ({ ...DEFAULT_HOTKEYS, ...(loadSettings().hotkeys || {}) });

// Registers the hotkeys and returns the ones another app already uses.
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const failed = [];
  for (const [action, key] of Object.entries(currentHotkeys())) {
    if (!key || !HOTKEY_ACTIONS[action]) continue;
    let ok = false;
    try { ok = globalShortcut.register(key, HOTKEY_ACTIONS[action]); } catch {}
    if (!ok) { failed.push(action); console.warn('Could not register hotkey', key); }
  }
  return failed;
}
ipcMain.handle('get-hotkeys', () => ({ keys: currentHotkeys(), defaults: DEFAULT_HOTKEYS }));
ipcMain.handle('set-hotkeys', (_e, keys) => {
  saveSettings({ hotkeys: keys || {} });
  return { keys: currentHotkeys(), failed: registerHotkeys() };
});
// While you're choosing a new key, the old hotkeys are switched off so pressing them doesn't fire.
ipcMain.handle('pause-hotkeys', (_e, paused) => { if (paused) globalShortcut.unregisterAll(); else registerHotkeys(); });

// ---- Strat files ----
function readStratsFrom(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.toLowerCase().endsWith('.json'))
    .map(f => {
      const file = path.join(dir, f);
      try {
        const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { file, name: strat.name || f, mode: strat.mode || '', map: strat.map || '', difficulty: strat.difficulty || '', players: (strat.players || []).length };
      } catch (e) {
        return { file, name: f + ' (broken file)', error: String(e.message) };
      }
    });
}

ipcMain.handle('list-strats', () => {
  const dirs = [...new Set([...bundledStratsDirs, appDataStratsDir()])];
  return dirs.flatMap(readStratsFrom);
});

ipcMain.handle('load-strat', (_e, file) => {
  const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Turn the map path into a file:// URL the page can show.
  const mapUrl = (rel) => {
    if (!rel) return null;
    const mapPath = path.resolve(path.dirname(file), rel);
    return fs.existsSync(mapPath) ? 'file://' + mapPath.replace(/\\/g, '/') : null;
  };
  strat.placementMapUrl = mapUrl(strat.placementMap);
  // Multiplayer strats: every player has their own map.
  for (const p of strat.players || []) p.placementMapUrl = mapUrl(p.placementMap);
  // Guide images (like a shrines table) that you can pop up over the overlay.
  for (const holder of [strat, ...(strat.players || [])]) for (const g of holder.guides || []) g.imageUrl = mapUrl(g.image);
  return strat;
});

// ---- Sharing: a strat and its maps packed into one file ----
// The maps go inside the JSON as "embeddedMaps": { "maps/x.png": "data:image/png;base64,..." }.
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const EXT = Object.fromEntries(Object.entries(MIME).map(([e, m]) => [m, e === '.jpeg' ? '.jpg' : e]));
// Every image a strat points to: placement maps and guide images, with the file name suffix each gets.
function imageRefs(strat) {
  const refs = [];
  [strat, ...(strat.players || [])].forEach((holder, i) => {
    const p = i === 0 ? '' : `-p${i}`;
    if (holder.placementMap) refs.push({ obj: holder, key: 'placementMap', suffix: p });
    for (const g of holder.guides || []) if (g.image) refs.push({ obj: g, key: 'image', suffix: `${p}-guide-${slugify(g.name || 'guide')}` });
  });
  return refs;
}

function packMaps(strat, fromDir) {
  const embedded = { ...(strat.embeddedMaps || {}) };
  for (const { obj, key } of imageRefs(strat)) {
    const rel = obj[key];
    const p = path.resolve(fromDir, rel);
    if (embedded[rel] || !fs.existsSync(p)) continue;
    let bytes = fs.readFileSync(p), mime = MIME[path.extname(p).toLowerCase()] || 'image/png';
    // Big screenshots get shrunk a bit so the shared file stays small enough for Discord.
    if (bytes.length > 1.5e6) {
      let img = nativeImage.createFromBuffer(bytes);
      if (!img.isEmpty()) {
        if (img.getSize().width > 1600) img = img.resize({ width: 1600, quality: 'best' });
        bytes = img.toJPEG(85); mime = 'image/jpeg';
      }
    }
    embedded[rel] = `data:${mime};base64,` + bytes.toString('base64');
  }
  if (Object.keys(embedded).length) strat.embeddedMaps = embedded; else delete strat.embeddedMaps;
  return strat;
}

const slugify = (name) => (String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'strat').slice(0, 50);
function freeBase(dir, name) {
  const slug = slugify(name);
  let base = slug, n = 2;
  while (fs.existsSync(path.join(dir, base + '.json'))) base = `${slug}-${n++}`;
  return base;
}

// Saves a new strat in your strats folder, unpacking any maps that travel inside it.
function writeNewStrat(strat, dir, base) {
  fs.mkdirSync(path.join(dir, 'maps'), { recursive: true });
  const embedded = strat.embeddedMaps || {};
  delete strat.embeddedMaps;
  for (const { obj, key, suffix } of imageRefs(strat)) {
    const data = embedded[obj[key]];
    const m = typeof data === 'string' && data.match(/^data:(image\/[\w+.-]+);base64,(.+)$/s);
    if (!m) continue;
    const rel = `maps/${base}${suffix}${EXT[m[1]] || '.png'}`;
    fs.writeFileSync(path.join(dir, rel), Buffer.from(m[2], 'base64'));
    obj[key] = rel;
  }
  const file = path.join(dir, base + '.json');
  fs.writeFileSync(file, JSON.stringify(strat, null, 2));
  return file;
}

ipcMain.handle('import-strat', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Add a strat file',
    filters: [{ name: 'Strat files', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const src = res.filePaths[0];
  const strat = JSON.parse(fs.readFileSync(src, 'utf8')); // throws if the file is not valid
  // Maps either travel inside the file (a shared strat) or sit next to it.
  packMaps(strat, path.dirname(src));
  const dir = userStratsDir();
  return writeNewStrat(strat, dir, freeBase(dir, strat.name || path.basename(src, '.json')));
});

ipcMain.handle('export-strat', async (_e, file) => {
  try {
    const strat = packMaps(JSON.parse(fs.readFileSync(file, 'utf8')), path.dirname(file));
    const res = await dialog.showSaveDialog(win, {
      title: 'Share this strat',
      defaultPath: path.join(app.getPath('downloads'), slugify(strat.name) + '.json'),
      filters: [{ name: 'Strat files', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(strat, null, 2));
    shell.showItemInFolder(res.filePath);
    return { ok: true, file: res.filePath };
  } catch (e) {
    return { ok: false, error: 'Could not share it: ' + e.message };
  }
});

// Save changes made in the strat editor. playerIndex picks which player's steps were edited.
ipcMain.handle('save-strat-edit', (_e, file, playerIndex, patch) => {
  try {
    const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of ['name', 'mode', 'map', 'difficulty']) {
      const v = String(patch[k] ?? '').trim();
      if (v) strat[k] = v; else if (k !== 'name') delete strat[k];
    }
    const target = playerIndex === null || playerIndex === undefined ? strat : strat.players[playerIndex];
    if (Array.isArray(patch.steps) && patch.steps.length) target.steps = patch.steps;
    if (Array.isArray(patch.notes)) {
      const notesOn = target !== strat && target.notes ? target : strat;
      if (patch.notes.length) notesOn.notes = patch.notes; else delete notesOn.notes;
    }
    fs.writeFileSync(file, JSON.stringify(strat, null, 2));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Could not save: ' + e.message };
  }
});

ipcMain.handle('switch-mode', () => switchMode());

// Save a strat pasted as text (usually JSON from an AI), with an optional map image.
ipcMain.handle('save-strat-text', (_e, text, mapPath, mapBytes, link) => {
  let strat;
  try {
    // AIs often wrap JSON in ```json fences; strip them and anything around the outer { }.
    const raw = String(text || '');
    const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
    strat = JSON.parse(json);
  } catch {
    return { ok: false, error: "That isn't valid strat JSON. Copy the AI's whole answer and try again." };
  }
  const hasSteps = Array.isArray(strat.steps) && strat.steps.length;
  const hasPlayers = Array.isArray(strat.players) && strat.players.length && strat.players.every(p => Array.isArray(p.steps) && p.steps.length);
  if (!hasSteps && !hasPlayers) return { ok: false, error: 'The strat has no steps. Ask the AI to follow the format exactly.' };
  strat.formatVersion = strat.formatVersion || 1;
  strat.name = strat.name || 'New strat';
  if (cleanLink(link)) strat.source = cleanLink(link);

  const dir = userStratsDir();
  fs.mkdirSync(path.join(dir, 'maps'), { recursive: true });
  const base = freeBase(dir, strat.name);
  if (mapBytes && mapBytes.length) {
    const rel = `maps/${base}.png`;
    fs.writeFileSync(path.join(dir, rel), Buffer.from(mapBytes));
    strat.placementMap = rel;
  } else if (mapPath && fs.existsSync(mapPath)) {
    const rel = `maps/${base}${path.extname(mapPath).toLowerCase() || '.png'}`;
    fs.copyFileSync(mapPath, path.join(dir, rel));
    strat.placementMap = rel;
    if (strat.embeddedMaps) delete strat.embeddedMaps[rel];
  }
  return { ok: true, file: writeNewStrat(strat, dir, base) };
});

ipcMain.handle('pick-map', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose the placement map image',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    properties: ['openFile'],
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('copy-text', (_e, text) => clipboard.writeText(String(text)));

// The image on the clipboard as PNG bytes (or null), for the "Paste image" buttons.
// Remove a strat (after asking). It goes to the Trash/Recycle Bin, with its map images,
// so it can still be recovered from there.
ipcMain.handle('delete-strat', async (_e, file) => {
  let strat = {};
  try { strat = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Remove', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Remove "${strat.name || path.basename(file)}"?`,
    detail: 'The strat and its map images go to the Trash, so you can still get them back from there.',
  });
  if (response !== 0) return { ok: false, cancelled: true };
  const dir = path.dirname(file);
  const maps = imageRefs(strat).map(r => r.obj[r.key]);
  try {
    await shell.trashItem(file);
    for (const rel of maps) {
      const p = path.resolve(dir, rel);
      // Only remove maps no other strat in this folder still uses.
      const usedElsewhere = fs.readdirSync(dir).filter(f => f.endsWith('.json')).some(f => {
        try { return fs.readFileSync(path.join(dir, f), 'utf8').includes(rel); } catch { return false; }
      });
      if (!usedElsewhere && p.startsWith(dir) && fs.existsSync(p)) await shell.trashItem(p);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Could not remove it: ' + e.message };
  }
});

ipcMain.handle('read-clipboard-image', () => {
  const img = clipboard.readImage();
  return img.isEmpty() ? null : img.toPNG();
});

// Replace the placement map of a saved strat (or of one player in a multiplayer strat).
ipcMain.handle('set-strat-map', (_e, file, playerIndex, bytes) => {
  try {
    const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
    const base = path.basename(file, '.json') + (playerIndex === null ? '' : `-p${playerIndex + 1}`);
    const rel = `maps/${base}-${Date.now()}.png`;
    fs.mkdirSync(path.join(path.dirname(file), 'maps'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), rel), Buffer.from(bytes));
    const target = playerIndex === null ? strat : strat.players[playerIndex];
    const old = target.placementMap;
    target.placementMap = rel;
    fs.writeFileSync(file, JSON.stringify(strat, null, 2));
    // Remove the old pasted map if it was one of ours (keeps the maps folder tidy).
    if (old && /-\d{13}\.png$/.test(old)) fs.rmSync(path.join(path.dirname(file), old), { force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Could not save the map: ' + e.message };
  }
});
// Add a guide image (pasted from the clipboard) to a strat, or remove one.
ipcMain.handle('add-guide', (_e, file, playerIndex, name, bytes) => {
  try {
    const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
    const holder = playerIndex === null || playerIndex === undefined ? strat : strat.players[playerIndex];
    const title = String(name || '').trim() || 'Guide';
    const rel = `maps/${path.basename(file, '.json')}-guide-${slugify(title)}-${Date.now()}.png`;
    fs.mkdirSync(path.join(path.dirname(file), 'maps'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), rel), Buffer.from(bytes));
    holder.guides = [...(holder.guides || []), { name: title, image: rel }];
    fs.writeFileSync(file, JSON.stringify(strat, null, 2));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Could not add the guide: ' + e.message };
  }
});
ipcMain.handle('remove-guide', (_e, file, image) => {
  try {
    const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const h of [strat, ...(strat.players || [])]) {
      if (!h.guides) continue;
      h.guides = h.guides.filter(g => g.image !== image);
      if (!h.guides.length) delete h.guides;
    }
    fs.writeFileSync(file, JSON.stringify(strat, null, 2));
    if (/-\d{13}\.png$/.test(image)) fs.rmSync(path.join(path.dirname(file), image), { force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Could not remove the guide: ' + e.message };
  }
});

// Strat links (the doc or video the strat came from) open in the normal browser.
function cleanLink(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  const withScheme = /^[a-z]+:\/\//i.test(u) ? u : 'https://' + u;
  try { const p = new URL(withScheme); return /^https?:$/.test(p.protocol) ? p.href : null; } catch { return null; }
}
ipcMain.handle('open-external', (_e, url) => {
  const u = cleanLink(url);
  if (u) shell.openExternal(u);
});
// Set or clear the strat link of a saved strat.
ipcMain.handle('set-strat-link', (_e, file, url) => {
  const u = cleanLink(url);
  if (u === null) return { ok: false, error: "That doesn't look like a web link." };
  try {
    const strat = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (u) strat.source = u; else delete strat.source;
    fs.writeFileSync(file, JSON.stringify(strat, null, 2));
    return { ok: true, source: u };
  } catch (e) {
    return { ok: false, error: 'Could not save the link: ' + e.message };
  }
});
ipcMain.handle('open-strats-folder', () => {
  fs.mkdirSync(userStratsDir(), { recursive: true });
  return shell.openPath(userStratsDir());
});
ipcMain.on('move-by', (_e, dx, dy) => {
  if (!win || mode !== 'overlay') return;
  const [x, y] = win.getPosition();
  win.setPosition(Math.round(x + dx), Math.round(y + dy));
  snapSoon();
});
// When you let go near a screen edge (or past it), the overlay snaps flush against it.
const SNAP_DISTANCE = 40;
function snapToEdges() {
  if (!win || win.isDestroyed() || mode !== 'overlay') return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const right = area.x + area.width, bottom = area.y + area.height;
  let { x, y } = b;
  // "Near" includes being dragged partly off the screen.
  if (b.x < area.x + SNAP_DISTANCE) x = area.x;
  else if (b.x + b.width > right - SNAP_DISTANCE) x = right - b.width;
  if (b.y < area.y + SNAP_DISTANCE) y = area.y;
  else if (b.y + b.height > bottom - SNAP_DISTANCE) y = bottom - b.height;
  if (x !== b.x || y !== b.y) win.setPosition(x, y);
}
// Backup in case the "mouse released" message never arrives: snap shortly after the last move.
let snapTimer = null;
function snapSoon() { clearTimeout(snapTimer); snapTimer = setTimeout(snapToEdges, 300); }

ipcMain.on('move-done', () => {
  if (!win || mode !== 'overlay') return;
  clearTimeout(snapTimer);
  snapToEdges();
  const b = win.getBounds();
  const prev = loadSettings().overlayBounds || b;
  saveSettings({ overlayBounds: collapsed ? { ...b, height: prev.height } : b });
});
ipcMain.handle('set-collapsed', (_e, value, barHeight) => setCollapsed(value, barHeight));
ipcMain.handle('get-settings', () => loadSettings());
ipcMain.handle('save-settings', (_e, patch) => saveSettings(patch));
ipcMain.handle('close', () => app.quit());

app.whenReady().then(() => {
  mode = 'overlay'; // always start as the overlay
  createWindow();
  registerHotkeys();
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
