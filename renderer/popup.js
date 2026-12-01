// The pop-up window: one big image (a guide or the placement map). Click it or press Esc to close.
const params = new URLSearchParams(location.search);
document.getElementById('img').src = params.get('src') || '';
document.getElementById('title').textContent = params.get('title') || '';
document.title = params.get('title') || 'StratOverlay';
document.getElementById('hint').textContent = 'Click or Esc to close';
const close = () => window.close();
document.getElementById('img').onclick = close;
document.getElementById('close').onclick = close;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
