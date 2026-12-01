// StratOverlay page: shows the current strat, its map and one step at a time.
const $ = (id) => document.getElementById(id);

// Each tower in the loadout gets its own color, used on its chip and wherever the step text names it.
const TOWER_COLORS = ['#ff6b6b', '#4dabf7', '#b197fc', '#ffa94d', '#51cf66', '#f783ac'];
const NOTE_COLORS = ['#4dabf7', '#51cf66', '#b197fc', '#ffa94d', '#f783ac'];
let towerColor = {};
const esc = (t) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Color tower names (and their plurals) and key words like Max / Chain in a step.
function colorize(text) {
  let html = esc(text);
  const names = Object.keys(towerColor).flatMap(n => n.split(' / ').map(part => [part, towerColor[n]]));
  names.sort((x, y) => y[0].length - x[0].length);
  const marks = [];
  for (const [name, color] of names) {
    const re = new RegExp('\\b(' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:e?s)?)\\b', 'gi');
    html = html.replace(re, (m) => { marks.push(`<span class="tw" style="color:${color}">${m}</span>`); return `\u0000${marks.length - 1}\u0000`; });
  }
  html = html.replace(/\b(Max|Chain(?: Call To Arms| CTA)?!?|1 by 1|Lv \d+[A-Z]?|\d[AB])\b/g, '<b class="kw">$1</b>');
  return html.replace(/\u0000(\d+)\u0000/g, (_m, i) => marks[i]);
}
let mode = 'overlay';
let collapsed = false;

// The main process tells us which mode we're in (and whether the overlay is collapsed).
function setModeUI(info) {
  mode = info.mode;
  collapsed = !!info.collapsed;
  document.body.classList.toggle('overlay', mode === 'overlay');
  document.body.classList.toggle('window', mode === 'window');
  document.body.classList.toggle('collapsed', collapsed && mode === 'overlay');
  $('modeBtn').innerHTML = mode === 'overlay' ? '⛶<span class="lbl"> Fullscreen</span>' : '▣<span class="lbl"> Overlay</span>';
  $('collapseBtn').textContent = collapsed ? '▸' : '▾';
}
document.body.classList.add('overlay');

function toggleCollapse() {
  if (mode !== 'overlay') return;
  collapsed = !collapsed;
  setModeUI({ mode, collapsed });
  if (collapsed) fitCollapsed(true);
  else window.bridge.setCollapsed(false, null);
}

// Measure how tall the collapsed bar needs to be for the current step, so a step that
// wraps onto 2 or 3 lines makes the bar taller (and a short one makes it shorter again).
let lastBarHeight = 0;
function fitCollapsed(force = false) {
  if (!collapsed || mode !== 'overlay') return;
  requestAnimationFrame(() => {
    const panel = $('panel');
    panel.style.height = 'auto';
    const barHeight = Math.ceil(panel.getBoundingClientRect().height) + 2;
    panel.style.height = '';
    if (force || barHeight !== lastBarHeight) {
      lastBarHeight = barHeight;
      window.bridge.setCollapsed(true, barHeight);
    }
  });
}

let strats = [];
let strat = null;
let currentFile = null;
let rawStrat = null;
let player = null;
let baseStrat = null;
const progressKey = () => player === null ? currentFile : `${currentFile}#${player}`;
let step = 0;
let settings = {};

async function init() {
  settings = await window.bridge.getSettings();
  applyOpacity(settings.opacity ?? 92);
  $('opacity').value = settings.opacity ?? 92;
  $('showMap').checked = settings.showMap !== false;
  document.body.classList.toggle('hide-map', settings.showMap === false);

  await refreshList(settings.lastStrat);
}

async function refreshList(selectFile) {
  strats = await window.bridge.list();
  const picker = $('stratPicker');
  picker.innerHTML = '';
  if (!strats.length) {
    picker.innerHTML = '<option>No strats yet</option>';
    strat = null;
    showAddScreen(true);
    return;
  }
  showAddScreen(false);
  fillPicker();
  const pick = strats.find(s => s.file === selectFile && !s.error) || strats.find(s => !s.error);
  if (pick) { picker.value = pick.file; await openStrat(pick.file); }
}

async function openStrat(file) {
  rawStrat = await window.bridge.load(file);
  currentFile = file;
  window.bridge.saveSettings({ lastStrat: file });
  settings.lastStrat = file;

  // Multiplayer strats get a player picker; each player has their own loadout, map and steps.
  const players = rawStrat.players || [];
  $('players').innerHTML = '';
  $('players').style.display = players.length ? '' : 'none';
  players.forEach((p, i) => {
    const b = document.createElement('button');
    b.textContent = p.name || `Player ${i + 1}`;
    b.onclick = () => choosePlayer(i);
    $('players').appendChild(b);
  });
  const savedPlayer = (settings.players || {})[file] ?? 0;
  choosePlayer(players.length ? Math.min(savedPlayer, players.length - 1) : null);
}

function choosePlayer(index) {
  closeGuide();
  player = index;
  baseStrat = index === null ? rawStrat : { ...rawStrat, ...rawStrat.players[index] };
  [...$('players').children].forEach((b, i) => b.classList.toggle('active', i === index));
  if (index !== null) {
    settings.players = { ...(settings.players || {}), [currentFile]: index };
    window.bridge.saveSettings({ players: settings.players });
  }
  applyChoices();
}

// ---- Variants: a strat can offer choices like "DJ Booth or Commander" ----
// Steps with "if": {"support": "DJ Booth"} only show for that pick, and "{support}" in text becomes the pick.
function pickedChoices() {
  const saved = (settings.choices || {})[currentFile] || {};
  const picked = {};
  for (const c of baseStrat.choices || []) picked[c.id] = c.options.includes(saved[c.id]) ? saved[c.id] : c.options[0];
  return picked;
}

function setChoice(id, value) {
  const all = settings.choices || {};
  settings.choices = { ...all, [currentFile]: { ...(all[currentFile] || {}), [id]: value } };
  window.bridge.saveSettings({ choices: settings.choices });
  applyChoices();
}

function applyChoices() {
  const picked = pickedChoices();
  const sub = (t) => t && t.replace(/\{([\w-]+)\}/g, (m, id) => picked[id] ?? m);
  const fits = (s) => !s.if || Object.entries(s.if).every(([id, v]) => picked[id] === v);
  const choices = baseStrat.choices || [];
  strat = {
    ...baseStrat,
    // _i remembers where each step sits in the strat file, so the editor can jump to it.
    steps: baseStrat.steps.map((s, i) => ({ ...s, _i: i })).filter(fits).map(s => ({ ...s, text: sub(s.text), tip: sub(s.tip) })),
    loadout: (baseStrat.loadout || []).map(t => {
      const c = t.choice && choices.find(c => c.id === t.choice);
      return c ? { ...t, label: picked[c.id], options: c.options } : t;
    }),
    notes: (baseStrat.notes || []).map(sub),
  };

  $('choices').innerHTML = '';
  $('choices').style.display = choices.length ? '' : 'none';
  for (const c of choices) {
    const row = document.createElement('div');
    row.className = 'choiceRow';
    const label = document.createElement('span');
    label.textContent = c.label || c.id;
    row.appendChild(label);
    for (const o of c.options) {
      const b = document.createElement('button');
      b.textContent = o;
      b.classList.toggle('active', picked[c.id] === o);
      b.onclick = () => setChoice(c.id, o);
      row.appendChild(b);
    }
    $('choices').appendChild(row);
  }

  const saved = (settings.progress || {})[progressKey()];
  step = Math.min(saved ?? 0, strat.steps.length - 1);

  $('meta').textContent = [strat.mode, strat.map, strat.difficulty].filter(Boolean).join(' · ');
  renderLinks();
  if (strat.placementMapUrl) {
    $('map').src = strat.placementMapUrl; $('map').style.display = ''; $('noMap').style.display = 'none';
  } else {
    $('map').style.display = 'none'; $('noMap').style.display = '';
  }
  towerColor = {};
  (strat.loadout || []).forEach((t, i) => {
    const c = TOWER_COLORS[i % TOWER_COLORS.length];
    towerColor[t.tower] = c;
    // Options like "DJ Booth" or "Juggernaut (bottom path)" share their slot's color in the text.
    for (const o of t.options || []) { const n = o.split(' (')[0].trim(); if (!(n in towerColor)) towerColor[n] = c; }
  });
  $('notes').innerHTML = '';
  (strat.notes || []).forEach((n, i) => {
    const li = document.createElement('li'); li.innerHTML = colorize(n);
    li.style.setProperty('--c', NOTE_COLORS[i % NOTE_COLORS.length]);
    $('notes').appendChild(li);
  });
  render();
}

// Clickable links to the strat doc and video (a player's own video wins over the strat's).
function renderLinks() {
  const links = [];
  if (strat.source) links.push(['📄 Strat doc', strat.source]);
  if (strat.video) links.push(['▶ Video', strat.video]);
  const guides = currentGuides();
  $('links').innerHTML = '';
  $('links').style.display = links.length || guides.length ? '' : 'none';
  for (const [label, url] of links) {
    const a = document.createElement('a');
    a.href = '#'; a.textContent = label; a.title = url;
    a.onclick = (e) => { e.preventDefault(); window.bridge.openExternal(url); };
    $('links').appendChild(a);
  }
  guides.forEach((g, i) => {
    const b = document.createElement('button');
    b.className = 'guideBtn'; b.textContent = '🖼 ' + (g.name || 'Guide');
    if (i === 0 && hotkeys.toggleGuide) b.dataset.key = prettyKey(hotkeys.toggleGuide);
    b.onclick = () => toggleGuide(i);
    $('links').appendChild(b);
  });
  renderGuideSettings();
  $('linkInput').value = rawStrat.source || '';
}

function render() {
  if (!strat) return;
  const s = strat.steps[step];
  $('stepCount').textContent = `Step ${step + 1} / ${strat.steps.length}` + (s.wave ? ` · Wave ${s.wave}` : '');
  $('stepText').innerHTML = colorize(s.text);
  $('stepTip').textContent = s.tip || '';
  $('progressFill').style.width = (strat.steps.length > 1 ? (step / (strat.steps.length - 1)) * 100 : 100) + '%';
  // The upcoming step, faded, so you can save up and get ready for it.
  const next = strat.steps[step + 1];
  $('nextStep').classList.toggle('last', !next);
  $('nextText').innerHTML = next ? colorize(next.text) + (next.wave && next.wave !== s.wave ? ` <span class="nextWave">· Wave ${esc(String(next.wave))}</span>` : '') : 'Last step 🎉';
  $('prevBtn').disabled = step === 0;
  $('firstBtn').disabled = step === 0;
  $('nextBtn').disabled = step === strat.steps.length - 1;

  const active = new Set(s.towers || []);
  $('loadout').innerHTML = '';
  for (const t of strat.loadout || []) {
    const chip = document.createElement('span');
    chip.className = 'chip' + (active.has(t.tower) ? ' active' : '');
    chip.style.setProperty('--c', towerColor[t.tower]);
    chip.textContent = t.label || t.tower;
    if (t.options) chip.title = 'Options: ' + t.options.join(', ');
    $('loadout').appendChild(chip);
  }

  settings.progress = { ...(settings.progress || {}), [progressKey()]: step };
  window.bridge.saveSettings({ progress: settings.progress });
  fitCollapsed();
}

function go(action) {
  if (!strat) return;
  if (action === 'next') step = Math.min(step + 1, strat.steps.length - 1);
  if (action === 'prev') step = Math.max(step - 1, 0);
  if (action === 'first') step = 0;
  if (action === 'toggleCollapse') { toggleCollapse(); return; }
  if (action === 'popMap') { popMap(); return; }
  if (action === 'toggleGuide') { toggleGuide(0); return; }
  if (action === 'toggleMap') { $('showMap').checked = !$('showMap').checked; setMap($('showMap').checked); return; }
  render();
}

function setMap(show) {
  document.body.classList.toggle('hide-map', !show);
  window.bridge.saveSettings({ showMap: show });
}

function applyOpacity(v) { document.documentElement.style.setProperty('--alpha', v / 100); }

// ---- Hotkeys: shown on the buttons, and you can pick your own under Settings → Hotkeys ----
const isMac = navigator.platform.toUpperCase().includes('MAC');
const HOTKEY_LABELS = {
  next: 'Next step', prev: 'Previous step', first: 'Back to step 1', toggleMap: 'Show / hide map',
  switchMode: 'Overlay / fullscreen', toggleCollapse: 'Collapse / expand', toggleGuide: 'Pop up / hide guide', popMap: 'Pop up / hide map', hide: 'Hide / show overlay',
};
const HOTKEY_BUTTONS = { prev: 'prevBtn', next: 'nextBtn', switchMode: 'modeBtn', toggleCollapse: 'collapseBtn', first: 'restartBtn', toggleMap: 'showMapLabel' };
const KEY_SYMBOLS = { Right: '→', Left: '←', Up: '↑', Down: '↓' };
function prettyKey(acc) {
  if (!acc) return 'none';
  const mac = { Alt: '⌥', Option: '⌥', Command: '⌘', Cmd: '⌘', CommandOrControl: '⌘', Control: '⌃', Ctrl: '⌃', Shift: '⇧' };
  const win = { Command: 'Win', Cmd: 'Win', CommandOrControl: 'Ctrl', Control: 'Ctrl', Option: 'Alt' };
  const parts = acc.split('+').map(p => KEY_SYMBOLS[p] || (isMac ? mac[p] : win[p]) || p);
  return parts.join(isMac ? '' : '+');
}
let hotkeys = {}, hotkeyDefaults = {};
function applyHotkeyLabels() {
  if (strat) renderLinks();
  for (const [action, id] of Object.entries(HOTKEY_BUTTONS)) {
    if (hotkeys[action]) $(id).dataset.key = prettyKey(hotkeys[action]); else delete $(id).dataset.key;
  }
  $('firstBtn').title = `Back to the first step${hotkeys.first ? ' (' + prettyKey(hotkeys.first) + ')' : ''}`;
  $('keysText').textContent = Object.entries(HOTKEY_LABELS).filter(([a]) => hotkeys[a])
    .map(([a, l]) => `${prettyKey(hotkeys[a])} ${l.toLowerCase()}`).join(' · ') + ' · Esc leaves fullscreen';
  renderHotkeyList();
}
// Turn a key press into an Electron accelerator like "Alt+Right" or "Control+Shift+N".
function accelerator(e) {
  const c = e.code;
  let key = null;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^F\d{1,2}$/.test(c)) key = c;
  else if (/^Arrow/.test(c)) key = c.slice(5);
  else if (/^Numpad\d$/.test(c)) key = 'num' + c.slice(6);
  else key = { Space: 'Space', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.',
    Slash: '/', Backquote: '`', Backslash: '\\', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End', Insert: 'Insert', Delete: 'Delete', Tab: 'Tab' }[c] || null;
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.metaKey && isMac) mods.push('Command');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  // Plain letters would fire while you type in Roblox chat, so they need a modifier. F-keys are fine alone.
  if (!mods.length && !/^F\d/.test(key)) return { error: 'Add a modifier like ' + (isMac ? '⌥ Option, ⌃ Control or ⌘ Command' : 'Alt, Ctrl or Shift') };
  return [...mods, key].join('+');
}
let recording = null;
function renderHotkeyList() {
  const list = $('hotkeyList');
  list.innerHTML = '';
  for (const [action, label] of Object.entries(HOTKEY_LABELS)) {
    const row = document.createElement('div');
    row.className = 'hotkeyRow';
    const name = document.createElement('span'); name.textContent = label;
    const btn = document.createElement('button');
    btn.className = 'hotkeyBtn' + (recording === action ? ' recording' : '');
    btn.textContent = recording === action ? 'Press keys… (Esc cancels)' : prettyKey(hotkeys[action]);
    btn.title = 'Click, then press the new key combo';
    btn.onclick = () => startRecording(action);
    row.append(name, btn);
    list.appendChild(row);
  }
}
function startRecording(action) {
  recording = action;
  window.bridge.pauseHotkeys(true);
  renderHotkeyList();
}
async function stopRecording(newKey) {
  const action = recording;
  recording = null;
  if (newKey === undefined) { await window.bridge.pauseHotkeys(false); return renderHotkeyList(); }
  const keys = { ...hotkeys, [action]: newKey };
  // One combo can only do one thing: take it away from whatever had it before.
  for (const a of Object.keys(keys)) if (a !== action && keys[a] === newKey) { keys[a] = ''; toast(`Removed it from "${HOTKEY_LABELS[a]}"`, true); }
  await saveHotkeys(keys);
}
async function saveHotkeys(keys) {
  const res = await window.bridge.setHotkeys(keys);
  hotkeys = res.keys;
  applyHotkeyLabels();
  if (res.failed.length) toast(`${res.failed.map(a => prettyKey(hotkeys[a])).join(', ')} is already used by another app. Pick another combo.`, false);
}
document.addEventListener('keydown', (e) => {
  if (!recording) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === 'Escape') return stopRecording(undefined);
  const acc = accelerator(e);
  if (!acc) return; // just a modifier so far
  if (acc.error) return toast(acc.error, false);
  stopRecording(acc);
}, true);
$('resetHotkeysBtn').onclick = () => saveHotkeys({});
$('hotkeysBox').ontoggle = () => { if (!$('hotkeysBox').open && recording) stopRecording(undefined); };
window.bridge.getHotkeys().then(res => { hotkeys = res.keys; hotkeyDefaults = res.defaults; applyHotkeyLabels(); });

$('nextBtn').onclick = () => go('next');
$('prevBtn').onclick = () => go('prev');
$('restartBtn').onclick = () => go('first');
$('firstBtn').onclick = () => go('first');
$('stratPicker').onchange = (e) => { closeScreens(); openStrat(e.target.value); };
$('modeBtn').onclick = () => window.bridge.switchMode();
$('collapseBtn').onclick = toggleCollapse;
$('closeBtn').onclick = () => window.bridge.close();
$('showMap').onchange = (e) => setMap(e.target.checked);
$('opacity').oninput = (e) => { applyOpacity(e.target.value); window.bridge.saveSettings({ opacity: +e.target.value }); };
// ---- Screens (add, find, edit) replace the strat view while open ----
const SCREENS = { adding: 'addBtn', browsing: 'libBtn', editing: null };
function openScreen(name) {
  if (collapsed) toggleCollapse();
  for (const [cls, btn] of Object.entries(SCREENS)) {
    document.body.classList.toggle(cls, cls === name);
    if (btn) $(btn).classList.toggle('active', cls === name);
  }
  $('panel').scrollTop = 0;
}
const screenOpen = (name) => document.body.classList.contains(name);
function closeScreens() { openScreen(null); showAddScreen(false); }

// ---- Find a strat: search and sort by map, mode or difficulty ----
const DIFFICULTY_ORDER = ['easy', 'casual', 'medium', 'normal', 'intermediate', 'hard', 'molten', 'insane', 'fallen', 'nightmare'];
function sortValue(s, key) {
  if (key !== 'difficulty') return String(s[key] || '').toLowerCase();
  const i = DIFFICULTY_ORDER.indexOf(String(s.difficulty || '').toLowerCase());
  return i < 0 ? 'z' + String(s.difficulty || '').toLowerCase() : String(i).padStart(2, '0');
}
function sortedStrats(key) {
  return strats.filter(s => !s.error).sort((a, b) =>
    (sortValue(a, key) || '~').localeCompare(sortValue(b, key) || '~') || a.name.localeCompare(b.name));
}
const libSort = () => settings.libSort || 'name';
function fillPicker() {
  const picker = $('stratPicker');
  picker.innerHTML = '';
  const key = libSort();
  let group = null, groupName = null;
  for (const s of [...sortedStrats(key), ...strats.filter(s => s.error)]) {
    const opt = document.createElement('option');
    opt.value = s.file; opt.textContent = s.name; opt.disabled = !!s.error;
    if (key !== 'name' && !s.error) {
      const g = s[key] || 'Other';
      if (g !== groupName) { group = document.createElement('optgroup'); group.label = groupName = g; picker.appendChild(group); }
      group.appendChild(opt);
    } else picker.appendChild(opt);
  }
  if (currentFile) picker.value = currentFile;
}
function renderLib() {
  const q = $('libSearch').value.trim().toLowerCase();
  const key = libSort();
  $('libSort').value = key;
  const list = sortedStrats(key).filter(s => !q || [s.name, s.map, s.mode, s.difficulty].join(' ').toLowerCase().includes(q));
  $('libList').innerHTML = '';
  if (!list.length) { $('libList').innerHTML = '<p class="muted">No strats match that.</p>'; return; }
  let last = null;
  for (const s of list) {
    if (key !== 'name' && (s[key] || 'Other') !== last) {
      last = s[key] || 'Other';
      const h = document.createElement('div'); h.className = 'libGroup'; h.textContent = last;
      $('libList').appendChild(h);
    }
    const b = document.createElement('button');
    b.className = 'libItem' + (s.file === currentFile ? ' current' : '');
    const sub = [s.mode, s.map, s.difficulty, s.players ? `${s.players} players` : ''].filter(Boolean).join(' · ');
    b.innerHTML = `<b>${esc(s.name)}</b><span>${esc(sub)}</span>`;
    b.onclick = async () => { closeScreens(); $('stratPicker').value = s.file; await openStrat(s.file); };
    $('libList').appendChild(b);
  }
}
$('libBtn').onclick = () => {
  if (screenOpen('browsing')) return closeScreens();
  showAddScreen(false);
  openScreen('browsing');
  $('libSearch').value = '';
  renderLib();
  $('libSearch').focus();
};
$('libSearch').oninput = renderLib;
$('libSearch').onkeydown = (e) => { if (e.key === 'Enter') $('libList').querySelector('.libItem')?.click(); if (e.key === 'Escape') closeScreens(); };
$('libSort').onchange = (e) => { settings.libSort = e.target.value; window.bridge.saveSettings({ libSort: e.target.value }); renderLib(); fillPicker(); };

// ---- Edit a strat inside the app ----
let edSteps = [];
function editTarget() { return player === null ? rawStrat : rawStrat.players[player]; }
function openEditor(focusIndex = null) {
  if (!rawStrat) return;
  showAddScreen(false);
  openScreen('editing');
  const target = editTarget();
  $('edName').value = rawStrat.name || '';
  $('edMode').value = rawStrat.mode || '';
  $('edMap').value = rawStrat.map || '';
  $('edDifficulty').value = rawStrat.difficulty || '';
  $('edPlayerNote').textContent = player === null ? '' : `You're editing the steps of ${target.name || 'Player ' + (player + 1)}. Pick another player first to edit theirs.`;
  edSteps = JSON.parse(JSON.stringify(target.steps || []));
  $('edNotes').value = (target.notes || rawStrat.notes || []).join('\n');
  renderEdSteps();
  if (focusIndex !== null) {
    const box = $('edSteps').children[focusIndex];
    if (box) { box.scrollIntoView({ block: 'center' }); box.classList.add('focus'); box.querySelector('textarea').focus(); }
  }
}
function renderEdSteps() {
  const list = $('edSteps');
  list.innerHTML = '';
  edSteps.forEach((st, i) => {
    const box = document.createElement('div');
    box.className = 'edStep';
    const only = st.if ? ' <span class="edIf">only with ' + esc(Object.values(st.if).join(' + ')) + '</span>' : '';
    box.innerHTML = `<div class="edHead"><b>Step ${i + 1}</b>${only}<span class="edBtns">
      <button data-a="up" title="Move up">↑</button><button data-a="down" title="Move down">↓</button>
      <button data-a="add" title="Add a step below">＋</button><button data-a="del" title="Delete step" class="danger">✕</button></span></div>
      <textarea rows="2" spellcheck="false" placeholder="What to do"></textarea>
      <div class="edRow"><input class="edWave" placeholder="Wave" spellcheck="false"><input class="edTip" placeholder="Tip (optional)"></div>`;
    const [text, wave, tip] = [box.querySelector('textarea'), box.querySelector('.edWave'), box.querySelector('.edTip')];
    text.value = st.text || ''; wave.value = st.wave || ''; tip.value = st.tip || '';
    text.oninput = () => { st.text = text.value; };
    wave.oninput = () => { st.wave = wave.value; };
    tip.oninput = () => { st.tip = tip.value; };
    box.querySelector('.edBtns').onclick = (e) => {
      const a = e.target.dataset.a;
      if (!a) return;
      if (a === 'up' && i > 0) [edSteps[i - 1], edSteps[i]] = [edSteps[i], edSteps[i - 1]];
      if (a === 'down' && i < edSteps.length - 1) [edSteps[i + 1], edSteps[i]] = [edSteps[i], edSteps[i + 1]];
      if (a === 'add') edSteps.splice(i + 1, 0, { text: '', towers: [], _new: true });
      if (a === 'del') edSteps.splice(i, 1);
      renderEdSteps();
      if (a === 'add') $('edSteps').children[i + 1].querySelector('textarea').focus();
    };
    list.appendChild(box);
  });
}
$('edAddStep').onclick = () => {
  edSteps.push({ text: '', towers: [], _new: true });
  renderEdSteps();
  const last = $('edSteps').lastElementChild;
  last.scrollIntoView({ block: 'center' }); last.querySelector('textarea').focus();
};
$('edCancel').onclick = () => closeScreens();
$('edSave').onclick = async () => {
  const loadout = editTarget().loadout || rawStrat.loadout || [];
  const steps = edSteps.filter(st => (st.text || '').trim()).map(st => {
    const out = { ...st, text: st.text.trim() };
    for (const k of ['wave', 'tip']) { if (String(out[k] || '').trim()) out[k] = String(out[k]).trim(); else delete out[k]; }
    // New steps light up the loadout towers they mention.
    if (out._new) out.towers = loadout.map(t => t.tower).filter(n => out.text.toLowerCase().includes(n.toLowerCase()));
    delete out._new;
    return out;
  });
  if (!steps.length) return toast('A strat needs at least one step', false);
  const notes = $('edNotes').value.split('\n').map(n => n.trim()).filter(Boolean);
  const res = await window.bridge.saveStratEdit(currentFile, player, {
    name: $('edName').value, mode: $('edMode').value, map: $('edMap').value, difficulty: $('edDifficulty').value, steps, notes,
  });
  if (!res.ok) return toast(res.error, false);
  closeScreens();
  await refreshList(currentFile);
  toast('Strat saved', true);
};
$('editStratBtn').onclick = () => openEditor();
$('editStepBtn').onclick = () => openEditor(strat?.steps[step]?._i ?? null);

// ---- Guides: extra images (like a shrines table) you can pop up and down ----
function currentGuides() {
  if (!rawStrat) return [];
  const own = player === null ? [] : (rawStrat.players[player].guides || []);
  return [...(rawStrat.guides || []), ...own].filter(g => g.imageUrl);
}
// Guides and the map pop up in their own big window on top of the game; the overlay stays as it is.
let openGuide = null;
function imageSize(url) {
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => done({});
    img.src = url;
  });
}
async function popImage(url, title) {
  return window.bridge.togglePopup({ url, title, ...(await imageSize(url)) });
}
async function toggleGuide(i = 0) {
  const g = currentGuides()[i];
  if (!g) return;
  const opened = await popImage(g.imageUrl, g.name || 'Guide');
  openGuide = opened ? i : null;
}
function closeGuide() { openGuide = null; window.bridge.closePopup(); }
function popMap() {
  if (!strat || !strat.placementMapUrl) return toast('This strat has no placement map yet', false);
  openGuide = null;
  popImage(strat.placementMapUrl, 'Placement map' + (player === null ? '' : ` · ${strat.name || 'Player ' + (player + 1)}`));
}
$('map').title = 'Click to pop the map out bigger';
$('map').onclick = () => { if (mode !== 'overlay') popMap(); };
function renderGuideSettings() {
  $('guideItems').innerHTML = '';
  for (const g of currentGuides()) {
    const row = document.createElement('div'); row.className = 'guideItem';
    const name = document.createElement('span'); name.textContent = g.name || 'Guide';
    const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Remove this guide'; del.className = 'danger';
    del.onclick = async () => {
      const res = await window.bridge.removeGuide(currentFile, g.image);
      if (!res.ok) return toast(res.error, false);
      await reloadCurrent(); toast('Guide removed', true);
    };
    row.append(name, del); $('guideItems').appendChild(row);
  }
}
async function reloadCurrent() {
  const keep = player;
  closeGuide();
  rawStrat = await window.bridge.load(currentFile);
  choosePlayer(keep);
}
$('addGuideBtn').onclick = async () => {
  if (!currentFile) return;
  const bytes = await window.bridge.readClipboardImage();
  if (!bytes) return toast('Copy the guide image first, then press Paste image', false);
  const res = await window.bridge.addGuide(currentFile, player, $('guideName').value, bytes);
  if (!res.ok) return toast(res.error, false);
  $('guideName').value = '';
  await reloadCurrent(); toast('Guide added. Press it under the strat name to pop it up', true);
};

// ---- Share a strat as one file (maps included) ----
$('shareStratBtn').onclick = async () => {
  if (!currentFile) return;
  const res = await window.bridge.exportStrat(currentFile);
  if (res.cancelled) return;
  toast(res.ok ? 'Saved! Send that file to your friends. They add it with + → Import strat file' : res.error, res.ok);
};

// ---- Add a strat screen ----
let pickedMap = null;
function showAddScreen(show, firstTime = !strats.length) {
  if (show) openScreen('adding');
  document.body.classList.toggle('adding', show);
  $('addBtn').classList.toggle('active', show);
  $('addBtn').textContent = show && !firstTime ? '✕ Close' : '+';
  $('addBtn').title = show ? 'Close the add screen' : 'Add a strat';
  $('welcome').style.display = firstTime ? '' : 'none';
  $('addTitle').textContent = firstTime ? 'Welcome to StratOverlay' : 'Add a strat';
  $('cancelAddBtn').style.display = firstTime ? 'none' : '';
  if (show) { $('addMsg').textContent = ''; $('addMsg').className = ''; }
}
function addMessage(text, ok) { $('addMsg').textContent = text; $('addMsg').className = ok ? 'ok' : 'bad'; }

$('addBtn').onclick = () => showAddScreen(!document.body.classList.contains('adding') || !strats.length);
$('cancelAddBtn').onclick = () => showAddScreen(false);
$('copyPromptBtn').onclick = async () => {
  await window.bridge.copyText(window.AI_PROMPT);
  $('copyPromptBtn').textContent = '✅ Copied! Now paste it into an AI';
  setTimeout(() => { $('copyPromptBtn').textContent = '📋 Copy AI prompt'; }, 2500);
};
$('pickMapBtn').onclick = async () => {
  const file = await window.bridge.pickMap();
  if (file) { pickedMap = file; pickedMapBytes = null; showPickedMap(file.split(/[\\/]/).pop(), 'file://' + file.replace(/\\/g, '/')); }
};
$('pasteMapBtn').onclick = async () => {
  const bytes = await window.bridge.readClipboardImage();
  if (!bytes) return addMessage('There is no image on your clipboard. Copy a screenshot of the map first.', false);
  usePastedMap(bytes);
};
$('saveStratBtn').onclick = async () => {
  const res = await window.bridge.saveStratText($('stratJson').value, pickedMap, pickedMapBytes, $('stratLink').value);
  if (!res.ok) return addMessage(res.error, false);
  $('stratJson').value = ''; $('stratLink').value = ''; pickedMap = null; pickedMapBytes = null; showPickedMap('', '');
  await refreshList(res.file);
};

// ---- Pasting map images ----
let pickedMapBytes = null;
function showPickedMap(name, src) {
  $('mapName').textContent = name ? '✓ ' + name : '';
  $('mapPreview').src = src || '';
  $('mapPreview').style.display = src ? 'block' : 'none';
}
function usePastedMap(bytes) {
  pickedMapBytes = bytes; pickedMap = null;
  showPickedMap('Pasted image', URL.createObjectURL(new Blob([bytes], { type: 'image/png' })));
}
async function replaceCurrentMap(bytes) {
  if (!strat || !currentFile) return;
  const res = await window.bridge.setStratMap(currentFile, player, bytes);
  if (!res.ok) return toast(res.error, false);
  const keepPlayer = player;
  rawStrat = await window.bridge.load(currentFile);
  choosePlayer(keepPlayer);
  toast(keepPlayer === null ? 'Placement map updated' : `Map updated for ${strat.name || 'this player'}`, true);
}
let toastTimer = null;
function toast(text, ok) {
  $('toast').textContent = text; $('toast').className = 'show ' + (ok ? 'ok' : 'bad');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').className = ''; }, 2500);
}
$('deleteStratBtn').onclick = async () => {
  if (!currentFile) return;
  const res = await window.bridge.deleteStrat(currentFile);
  if (res.cancelled) return;
  if (!res.ok) return toast(res.error, false);
  const progress = { ...(settings.progress || {}) };
  for (const k of Object.keys(progress)) if (k === currentFile || k.startsWith(currentFile + '#')) delete progress[k];
  settings.progress = progress;
  window.bridge.saveSettings({ progress });
  await refreshList(null);
  toast('Strat removed (it is in the Trash)', true);
};
$('saveLinkBtn').onclick = async () => {
  if (!currentFile) return;
  const res = await window.bridge.setStratLink(currentFile, $('linkInput').value);
  if (!res.ok) return toast(res.error, false);
  rawStrat.source = res.source || undefined;
  baseStrat.source = rawStrat.source; strat.source = rawStrat.source;
  renderLinks();
  fitCollapsed();
  toast(res.source ? 'Strat link saved' : 'Strat link removed', true);
};
$('linkInput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('saveLinkBtn').click(); } };
$('replaceMapBtn').onclick = async () => {
  const bytes = await window.bridge.readClipboardImage();
  if (!bytes) return toast('There is no image on your clipboard. Copy a screenshot of the map first.', false);
  replaceCurrentMap(bytes);
};
// ⌘V / Ctrl+V with an image: on the add screen it becomes the new strat's map,
// otherwise it replaces the map of the strat (or player) you're looking at.
document.addEventListener('paste', async (e) => {
  const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (!item) return; // plain text pastes (like the JSON) work as normal
  e.preventDefault();
  const blob = item.getAsFile();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (document.body.classList.contains('adding')) usePastedMap(bytes);
  else replaceCurrentMap(bytes);
});

$('importBtn').onclick = async () => {
  try {
    const file = await window.bridge.importFile();
    if (file) await refreshList(file);
  } catch (e) {
    addMessage('That file could not be read: ' + e.message, false);
  }
};
$('openFolderBtn').onclick = () => window.bridge.openStratsFolder();

// Arrow keys also work while the StratOverlay window itself has focus.
document.addEventListener('keydown', (e) => {
  if (recording || ['SELECT', 'TEXTAREA', 'INPUT'].includes(e.target.tagName)) return;
  if (e.key === 'ArrowRight' || e.key === ' ') go('next');
  if (e.key === 'ArrowLeft') go('prev');
  if (e.key === 'Escape' && document.body.matches('.browsing, .editing')) return closeScreens();
  if (e.key === 'Escape' && mode === 'window') window.bridge.switchMode();
});
// Drag the overlay by holding the mouse on any empty spot (buttons, menus and text boxes still work).
(() => {
  let start = null, tap = null;
  const panel = $('panel');
  panel.addEventListener('pointerdown', (e) => {
    if (mode !== 'overlay' || e.button !== 0) return;
    if (e.target.closest('button, select, input, textarea, summary, label, a')) return;
    if (e.offsetX > panel.clientWidth) return; // clicking the scrollbar
    start = { x: e.screenX, y: e.screenY };
    // A click on the map (without dragging) pops it out bigger.
    tap = { x: e.screenX, y: e.screenY, onMap: e.target.id === 'map' };
    panel.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
  });
  panel.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dx = e.screenX - start.x, dy = e.screenY - start.y;
    if (dx || dy) { window.bridge.moveBy(dx, dy); start = { x: e.screenX, y: e.screenY }; }
  });
  const stop = (e) => {
    if (!start) return;
    start = null; document.body.classList.remove('dragging'); window.bridge.moveDone();
    if (tap && tap.onMap && e.type === 'pointerup' && Math.abs(e.screenX - tap.x) + Math.abs(e.screenY - tap.y) < 5) popMap();
    tap = null;
  };
  panel.addEventListener('pointerup', stop);
  panel.addEventListener('pointercancel', stop);
})();

window.bridge.onHotkey(go);
// No forced refit here: the main process answers every resize with a 'mode' message,
// so forcing it would loop and keep re-collapsing the window.
window.bridge.onMode((info) => { setModeUI(info); fitCollapsed(); });
window.addEventListener('resize', () => fitCollapsed());

init();
