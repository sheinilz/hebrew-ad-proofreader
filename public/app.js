// Hebrew Ad Proofreader — client side.
// Scanning uses /api/analyze (free-tier text model).
// Fixing is done locally on a canvas: cover the erroneous text with the
// background color and write the corrected text in its place.
// No paid image model is involved.

const els = {};
['dropZone','fileInput','fileMeta','loadSampleBtn','brandDictInput','analyzeBtn',
 'statusBanner','resultCard','fixesList','addFixBtn','previewCanvas','showGuides',
 'downloadPngBtn','downloadJpgBtn','shareBtn']
  .forEach((id) => { els[id] = document.getElementById(id); });

const state = {
  image: null,        // HTMLImageElement (original)
  fileName: 'מודעה',
  dataUrl: null,      // original image as data URL (for analyze)
  mimeType: 'image/png',
  fixes: [],
  originalCanvas: null, // offscreen copy of the original, for background sampling
};

const FONT_STACK = 'Heebo, Assistant, Rubik, "Segoe UI", Arial, sans-serif';
// Load quality Hebrew fonts (several weights) and redraw once ready, so the
// corrected text looks like designed ad typography, not a system fallback.
(function loadHebrewFonts() {
  try {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700;800;900&family=Assistant:wght@400;600;800&family=Rubik:wght@400;600;800&display=swap';
    document.head.appendChild(link);
    if (document.fonts?.load) {
      Promise.all([400,500,700,800,900].map((w) => document.fonts.load(`${w} 40px Heebo`, 'אבג')))
        .then(() => { if (state.image) drawPreview(); }).catch(() => {});
    }
  } catch { /* offline: fall back to system fonts */ }
})();

// ---------- helpers ----------
function setStatus(text, kind = 'info') {
  els.statusBanner.textContent = text;
  els.statusBanner.className = `status-banner ${kind}`;
}
function hideStatus() { els.statusBanner.className = 'status-banner hidden'; }
// Never show raw JS/network errors to the user — Hebrew messages only.
function friendlyError(err, fallback = 'משהו השתבש. נסו שוב בעוד רגע.') {
  const msg = err && err.message ? String(err.message) : '';
  return /[\u0590-\u05FF]/.test(msg) ? msg : fallback;
}
function escapeHtml(t) {
  return String(t ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
function validHex(c, fallback) {
  return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()) ? c.trim() : fallback;
}

// Gemini grounding often returns a 0-1000 scale despite being asked for
// percents. Normalize any value >100 down by 10x so boxes are not clamped
// into the bottom-right corner (the likely cause of "found but not fixed").
function pct(value, fallback) {
  let v = Number(value);
  if (!Number.isFinite(v)) return fallback;
  while (v > 100) v /= 10;
  return clamp(v, 0, 100);
}
function normalizeBox(box, fallback = { x: 10, y: 10, width: 30, height: 6 }) {
  if (!box || typeof box !== 'object') return { ...fallback };
  // If ANY coordinate exceeds 100 the whole box is on a 0-1000 scale:
  // divide every value, including small ones like height=60 (-> 6%).
  const raw = [box.x, box.y, box.width, box.height].map(Number);
  if (raw.some((v) => Number.isFinite(v) && v > 100)) {
    box = { x: raw[0] / 10, y: raw[1] / 10, width: raw[2] / 10, height: raw[3] / 10 };
  }
  const x = Math.min(98, pct(box.x, fallback.x));
  const y = Math.min(98, pct(box.y, fallback.y));
  return {
    x, y,
    width: Math.min(100 - x, Math.max(2, pct(box.width, fallback.width))),
    height: Math.min(100 - y, Math.max(1, pct(box.height, fallback.height))),
  };
}
function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return { r: 0, g: 0, b: 0 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}
function luminance({ r, g, b }) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
// Sample the REAL background from pixels in a ring just outside the box.
// Median per channel, so neighbouring letters / decorations don't skew it.
function sampleBackground(box) {
  const src = state.originalCanvas;
  if (!src) return null;
  const W = src.width, H = src.height;
  const bx = (box.x / 100) * W, by = (box.y / 100) * H;
  const bw = (box.width / 100) * W, bh = (box.height / 100) * H;
  const ringX = Math.max(6, bw * 0.12), ringY = Math.max(6, bh * 0.5);
  const x0 = Math.max(0, Math.floor(bx - ringX)), x1 = Math.min(W, Math.ceil(bx + bw + ringX));
  const y0 = Math.max(0, Math.floor(by - ringY)), y1 = Math.min(H, Math.ceil(by + bh + ringY));
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  let data;
  try { data = src.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data; }
  catch { return null; }
  const rs = [], gs = [], bs = [];
  const step = Math.max(1, Math.floor(Math.min(x1 - x0, y1 - y0) / 40));
  for (let y = 0; y < y1 - y0; y += step) {
    for (let x = 0; x < x1 - x0; x += step) {
      const px = x0 + x, py = y0 + y;
      const inside = px >= bx && px <= bx + bw && py >= by && py <= by + bh;
      if (inside) continue; // ring only, never the letters themselves
      const i = (y * (x1 - x0) + x) * 4;
      if (data[i + 3] < 200) continue;
      rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
    }
  }
  if (rs.length < 8) return null;
  const median = (arr) => arr.sort((a, b) => a - b)[Math.floor(arr.length / 2)];
  return rgbToHex(median(rs), median(gs), median(bs));
}
// Sample the ORIGINAL letter color from inside the box: pixels farthest
// from the background color are the ink. Median of the strongest cluster.
// Also estimate stroke weight from the ink coverage ratio.
function sampleInk(box, bgHex) {
  const src = state.originalCanvas;
  if (!src) return null;
  const W = src.width, H = src.height;
  const bx = Math.max(0, Math.floor((box.x / 100) * W));
  const by = Math.max(0, Math.floor((box.y / 100) * H));
  const bw = Math.min(W - bx, Math.ceil((box.width / 100) * W));
  const bh = Math.min(H - by, Math.ceil((box.height / 100) * H));
  if (bw < 4 || bh < 4) return null;
  let data;
  try { data = src.getContext('2d').getImageData(bx, by, bw, bh).data; }
  catch { return null; }
  const bg = hexToRgb(bgHex);
  const cands = [];
  let inkCount = 0, total = 0;
  const step = Math.max(1, Math.floor(Math.min(bw, bh) / 60));
  for (let y = 0; y < bh; y += step) {
    for (let x = 0; x < bw; x += step) {
      const i = (y * bw + x) * 4;
      if (data[i + 3] < 200) continue;
      total++;
      const dr = data[i] - bg.r, dg = data[i + 1] - bg.g, db = data[i + 2] - bg.b;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist > 70) { inkCount++; cands.push({ r: data[i], g: data[i + 1], b: data[i + 2], dist }); }
    }
  }
  if (cands.length < 6 || !total) return null;
  cands.sort((a, b) => b.dist - a.dist);
  const top = cands.slice(0, Math.max(6, Math.floor(cands.length * 0.35)));
  const median = (k) => top.map((c) => c[k]).sort((a, b) => a - b)[Math.floor(top.length / 2)];
  const inkRatio = inkCount / total;
  // Heavier original strokes -> heavier font weight.
  const weight = inkRatio > 0.34 ? 900 : inkRatio > 0.26 ? 800 : inkRatio > 0.18 ? 700 : inkRatio > 0.11 ? 500 : 400;
  return { color: rgbToHex(median('r'), median('g'), median('b')), inkRatio, weight };
}

// Give a fix sampled background + sampled original ink color/weight.
function applySampledColors(fix) {
  const draw = effectiveDraw(fix);
  const sampled = sampleBackground(draw.box);
  if (sampled && fix.bgAuto !== false) fix.bgColor = sampled;
  const ink = sampleInk(draw.box, fix.bgColor);
  if (ink) {
    fix.fontWeight = ink.weight;
    if (fix.textAuto !== false && contrastRatio(hexToRgb(ink.color), hexToRgb(fix.bgColor)) >= 2.2) {
      fix.textColor = ink.color;
    }
  }
  if (fix.textAuto !== false) {
    const bg = hexToRgb(fix.bgColor);
    if (contrastRatio(hexToRgb(fix.textColor), bg) < 2.6) {
      fix.textColor = contrastRatio({ r: 0, g: 0, b: 0 }, bg) >= contrastRatio({ r: 255, g: 255, b: 255 }, bg)
        ? '#111111' : '#ffffff';
    }
  }
  return fix;
}

// ---- Seamless cover patch ----
// Instead of a flat rectangle (visible sticker), rebuild the covered area
// by bilinear interpolation of the pixels just outside its four edges
// (edge-stretch): gradients and photo backgrounds continue through the
// patch. Alpha feathers to 0 across the padding zone, so there is no
// hard rectangle edge; inside the text box alpha is 1 (original hidden).
function drawCoverPatch(ctx, cover, boxPx, fix) {
  const src = state.originalCanvas;
  const cw = Math.max(1, Math.round(cover.w)), ch = Math.max(1, Math.round(cover.h));
  const patch = document.createElement('canvas');
  patch.width = cw; patch.height = ch;
  const pctx = patch.getContext('2d');
  const img = pctx.createImageData(cw, ch);
  const out = img.data;

  // Border samples from the original, 2px outside the cover.
  let border = null;
  if (src && fix.bgAuto !== false) {
    const W = src.width, H = src.height;
    const x0 = clamp(Math.round(cover.x) - 2, 0, W - 1);
    const x1 = clamp(Math.round(cover.x + cover.w) + 1, 0, W - 1);
    const y0 = clamp(Math.round(cover.y) - 2, 0, H - 1);
    const y1 = clamp(Math.round(cover.y + cover.h) + 1, 0, H - 1);
    try {
      const sctx = src.getContext('2d');
      border = {
        left: sctx.getImageData(x0, clamp(Math.round(cover.y), 0, H - ch), 1, Math.min(ch, H)).data,
        right: sctx.getImageData(x1, clamp(Math.round(cover.y), 0, H - ch), 1, Math.min(ch, H)).data,
        top: sctx.getImageData(clamp(Math.round(cover.x), 0, W - cw), y0, Math.min(cw, W), 1).data,
        bottom: sctx.getImageData(clamp(Math.round(cover.x), 0, W - cw), y1, Math.min(cw, W), 1).data,
        lh: Math.min(ch, H), tw: Math.min(cw, W),
      };
    } catch { border = null; }
  }
  const solid = hexToRgb(fix.bgColor);
  // Feather: full opacity inside boxPx (relative to cover), fading across pad.
  const inX0 = boxPx.x - cover.x, inY0 = boxPx.y - cover.y;
  const inX1 = inX0 + boxPx.w, inY1 = inY0 + boxPx.h;
  const featherX = Math.max(2, inX0), featherY = Math.max(2, inY0);
  const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

  for (let y = 0; y < ch; y++) {
    const ty = ch > 1 ? y / (ch - 1) : 0;
    for (let x = 0; x < cw; x++) {
      const tx = cw > 1 ? x / (cw - 1) : 0;
      let r, g, b;
      if (border) {
        const ly = Math.min(border.lh - 1, y) * 4;
        const txp = Math.min(border.tw - 1, x) * 4;
        // Horizontal interpolation left->right, vertical top->bottom, averaged.
        const hr = border.left[ly] * (1 - tx) + border.right[ly] * tx;
        const hg = border.left[ly + 1] * (1 - tx) + border.right[ly + 1] * tx;
        const hb = border.left[ly + 2] * (1 - tx) + border.right[ly + 2] * tx;
        const vr = border.top[txp] * (1 - ty) + border.bottom[txp] * ty;
        const vg = border.top[txp + 1] * (1 - ty) + border.bottom[txp + 1] * ty;
        const vb = border.top[txp + 2] * (1 - ty) + border.bottom[txp + 2] * ty;
        r = (hr + vr) / 2; g = (hg + vg) / 2; b = (hb + vb) / 2;
      } else { r = solid.r; g = solid.g; b = solid.b; }
      // Tiny deterministic grain so flat areas don't look airbrushed.
      const grain = ((x * 73856093) ^ (y * 19349663)) % 5 - 2;
      const ax = x < inX0 ? smooth(1 - (inX0 - x) / featherX)
        : x > inX1 ? smooth(1 - (x - inX1) / featherX) : 1;
      const ay = y < inY0 ? smooth(1 - (inY0 - y) / featherY)
        : y > inY1 ? smooth(1 - (y - inY1) / featherY) : 1;
      const i = (y * cw + x) * 4;
      out[i] = clamp(r + grain, 0, 255);
      out[i + 1] = clamp(g + grain, 0, 255);
      out[i + 2] = clamp(b + grain, 0, 255);
      out[i + 3] = Math.round(255 * Math.min(ax, ay));
    }
  }
  pctx.putImageData(img, 0, 0);
  ctx.drawImage(patch, cover.x, cover.y);
}
// Decide what to draw: the whole corrected line when we have a reliable
// line box much wider than the word box (more forgiving), else the word.
function effectiveDraw(fix) {
  const line = (fix.correctedLine || '').trim();
  if (line && fix.lineBox && fix.lineBox.width > fix.box.width * 1.8 && fix.lineBox.width >= 25) {
    return { text: line, box: fix.lineBox, isLine: true };
  }
  return { text: fix.corrected, box: fix.box, isLine: false };
}

// ---------- image loading ----------
function loadImageFromDataUrl(dataUrl, name, mimeType) {
  const img = new Image();
  img.onload = () => {
    state.image = img;
    state.dataUrl = dataUrl;
    state.mimeType = mimeType || 'image/png';
    state.fileName = (name || 'מודעה').replace(/\.[^.]+$/, '');
    state.fixes = [];
    const oc = document.createElement('canvas');
    oc.width = img.naturalWidth; oc.height = img.naturalHeight;
    oc.getContext('2d').drawImage(img, 0, 0);
    state.originalCanvas = oc;
    els.resultCard.classList.remove('hidden'); // preview visible immediately, before scanning
    els.fileMeta.textContent = `${name || 'תמונה'} · ${Math.round(img.naturalWidth)}×${Math.round(img.naturalHeight)}`;
    els.fileMeta.classList.remove('hidden');
    els.analyzeBtn.disabled = false;
    setStatus('התמונה נטענה. לחצו על "סריקת שגיאות עברית".', 'ok');
    renderFixesList();
    drawPreview();
  };
  img.onerror = () => setStatus('לא הצלחנו לקרוא את התמונה הזו. נסו קובץ אחר.', 'error');
  img.src = dataUrl;
}

function handleFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    setStatus('זה לא קובץ תמונה. בחרו תמונה (PNG, JPG או WebP).', 'error');
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    setStatus('התמונה גדולה מדי (מעל 8MB). נסו תמונה קטנה יותר.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => loadImageFromDataUrl(reader.result, file.name, file.type);
  reader.onerror = () => setStatus('קריאת הקובץ נכשלה. נסו שוב.', 'error');
  reader.readAsDataURL(file);
}

els.dropZone.addEventListener('click', () => els.fileInput.click());
els.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
});
els.fileInput.addEventListener('change', () => handleFile(els.fileInput.files[0]));
['dragover', 'dragenter'].forEach((ev) => els.dropZone.addEventListener(ev, (e) => {
  e.preventDefault(); els.dropZone.classList.add('dragging');
}));
['dragleave', 'drop'].forEach((ev) => els.dropZone.addEventListener(ev, (e) => {
  e.preventDefault(); els.dropZone.classList.remove('dragging');
}));
els.dropZone.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
document.addEventListener('paste', (e) => {
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (item) handleFile(item.getAsFile());
});

// Sample ad generated locally, with planted errors, so anyone can try instantly.
els.loadSampleBtn.addEventListener('click', () => {
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 1080;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 1080);
  g.addColorStop(0, '#fff3e0'); g.addColorStop(1, '#ffe0b2');
  x.fillStyle = g; x.fillRect(0, 0, 1080, 1080);
  x.textAlign = 'center'; x.direction = 'rtl';
  x.fillStyle = '#d9480f'; x.font = `bold 110px ${FONT_STACK}`;
  x.fillText('מבצצעים חמים!', 540, 240);
  x.fillStyle = '#2b2118'; x.font = `bold 64px ${FONT_STACK}`;
  x.fillText('הנחהה של 50% על הכל', 540, 420);
  x.font = `48px ${FONT_STACK}`;
  x.fillText('משלוח חינם חינם עד הבית', 540, 560);
  x.fillStyle = '#0b7285'; x.font = `bold 56px ${FONT_STACK}`;
  x.fillText('מהרו להזמין עוד היום', 540, 760);
  loadImageFromDataUrl(c.toDataURL('image/png'), 'מודעת-דוגמה.png', 'image/png');
});

// ---------- analyze ----------
els.analyzeBtn.addEventListener('click', async () => {
  if (!state.image) return;
  els.analyzeBtn.disabled = true;
  els.analyzeBtn.textContent = '⏳ סורקים את המודעה…';
  setStatus('קוראים את הטקסט בתמונה ובודקים את העברית. זה לוקח כמה שניות.', 'info');
  try {
    const brandDictionary = els.brandDictInput.value.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: state.dataUrl, mimeType: state.mimeType, brandDictionary }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'הסריקה נכשלה. נסו שוב בעוד רגע.');

    const seenLines = new Set();
    state.fixes = (data.fixes || []).map((f) => {
      let fontSizePercent = Number(f.fontSizePercent);
      if (!Number.isFinite(fontSizePercent) || fontSizePercent <= 0) fontSizePercent = 4;
      while (fontSizePercent > 25) fontSizePercent /= 10;
      const fix = {
        original: f.original || '',
        corrected: f.corrected || '',
        reason: f.reason || '',
        lineText: f.lineText || '',
        correctedLine: f.correctedLine || '',
        box: normalizeBox(f.box),
        lineBox: f.lineBox ? normalizeBox(f.lineBox) : null,
        textColor: validHex(f.textColor, '#1a1a1a'),
        bgColor: validHex(f.bgColor, '#ffffff'),
        fontSizePercent: clamp(fontSizePercent, 1, 25),
        bold: Boolean(f.bold),
        enabled: true,
        fontScale: 1,
        bgAuto: true,
        textAuto: true,
      };
      // If several fixes redraw the same whole line, draw it only once.
      const draw = effectiveDraw(fix);
      if (draw.isLine) {
        const key = `${Math.round(fix.lineBox.y)}|${fix.correctedLine}`;
        if (seenLines.has(key)) fix.correctedLine = '';
        else seenLines.add(key);
      }
      return applySampledColors(fix);
    });

    renderFixesList();
    els.resultCard.classList.remove('hidden');
    drawPreview();
    els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (state.fixes.length === 0) {
      setStatus('לא נמצאו שגיאות. העברית במודעה תקינה 🎉', 'ok');
    } else {
      setStatus(`נמצאו ${state.fixes.length} תיקונים. בדקו אותם למטה והורידו את התמונה המתוקנת.`, 'ok');
    }
  } catch (err) {
    setStatus(friendlyError(err, 'משהו השתבש בסריקה. נסו שוב.'), 'error');
  } finally {
    els.analyzeBtn.disabled = false;
    els.analyzeBtn.textContent = '🔍 סריקת שגיאות עברית';
  }
});

// ---------- fixes list ----------
function renderFixesList() {
  els.fixesList.innerHTML = '';
  if (state.fixes.length === 0) {
    els.fixesList.innerHTML = '<div class="no-fixes">אין תיקונים עדיין. סרקו את התמונה או הוסיפו תיקון ידני למטה.</div>';
    return;
  }
  state.fixes.forEach((fix, i) => {
    const item = document.createElement('div');
    item.className = 'fix-item' + (fix.enabled ? '' : ' off');
    item.innerHTML = `
      <div class="fix-head">
        <span class="fix-num">${i + 1}</span>
        <span class="fix-orig">${escapeHtml(fix.original) || '—'}</span>
        <span class="fix-arrow">←</span>
        <input class="fix-corrected" type="text" value="${escapeHtml(fix.corrected)}" aria-label="טקסט מתוקן" />
      </div>
      ${fix.reason ? `<p class="fix-reason">${escapeHtml(fix.reason)}</p>` : ''}
      <div class="fix-controls">
        <label class="switch"><input type="checkbox" class="fix-enabled" ${fix.enabled ? 'checked' : ''} /> פעיל</label>
        <label>גודל גופן <input type="range" class="fix-font" min="50" max="200" value="${Math.round(fix.fontScale * 100)}" /></label>
        <label>צבע טקסט <input type="color" class="fix-text-color" value="${validHex(fix.textColor, '#1a1a1a')}" /></label>
        <label>צבע רקע <input type="color" class="fix-bg-color" value="${validHex(fix.bgColor, '#ffffff')}" /></label>
      </div>`;
    item.querySelector('.fix-enabled').addEventListener('change', (e) => {
      fix.enabled = e.target.checked;
      item.classList.toggle('off', !fix.enabled);
      drawPreview();
    });
    item.querySelector('.fix-corrected').addEventListener('input', (e) => {
      fix.corrected = e.target.value;
      if (fix.correctedLine && fix.lineText && fix.original && fix.lineText.includes(fix.original)) {
        fix.correctedLine = fix.lineText.replace(fix.original, fix.corrected);
      }
      drawPreview();
    });
    item.querySelector('.fix-font').addEventListener('input', (e) => {
      fix.fontScale = Number(e.target.value) / 100;
      drawPreview();
    });
    item.querySelector('.fix-text-color').addEventListener('input', (e) => {
      fix.textColor = e.target.value; fix.textAuto = false; drawPreview();
    });
    item.querySelector('.fix-bg-color').addEventListener('input', (e) => {
      fix.bgColor = e.target.value; fix.bgAuto = false; drawPreview();
    });
    els.fixesList.appendChild(item);
  });
}

els.addFixBtn.addEventListener('click', () => {
  if (!state.image) return;
  const fix = applySampledColors({
    original: '', corrected: 'טקסט מתוקן', reason: 'תיקון ידני',
    lineText: '', correctedLine: '',
    box: { x: 35, y: 45, width: 30, height: 7 }, lineBox: null,
    textColor: '#1a1a1a', bgColor: '#ffffff',
    fontSizePercent: 4, bold: true, enabled: true, fontScale: 1,
    bgAuto: true, textAuto: true,
  });
  state.fixes.push(fix);
  renderFixesList();
  drawPreview();
});

// ---------- canvas drawing ----------
function renderToCanvas(canvas, { guides = false } = {}) {
  if (!state.image) return;
  const W = state.image.naturalWidth;
  const H = state.image.naturalHeight;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(state.image, 0, 0, W, H);

  state.fixes.forEach((fix, i) => {
    if (!fix.enabled) return;
    const draw = effectiveDraw(fix);
    if (!draw.text.trim()) return;
    const bx = (draw.box.x / 100) * W;
    const by = (draw.box.y / 100) * H;
    const bw = (draw.box.width / 100) * W;
    const bh = (draw.box.height / 100) * H;
    // Minimal cover: just enough pad to hide the original and to feather
    // the patch edges into the surroundings (no visible sticker).
    const padX = Math.max(bw * 0.07, W * 0.004, 4);
    const padY = Math.max(bh * 0.22, H * 0.003, 3);
    const coverX = Math.max(0, bx - padX), coverY = Math.max(0, by - padY);
    const coverW = Math.min(W - coverX, bw + padX * 2);
    const coverH = Math.min(H - coverY, bh + padY * 2);

    drawCoverPatch(ctx,
      { x: coverX, y: coverY, w: coverW, h: coverH },
      { x: bx, y: by, w: bw, h: bh }, fix);

    // Font: height matched to the original letters (box height), weight
    // matched to original stroke thickness. Shrink only if the corrected
    // text is wider than the original; never inflate to fill the cover.
    const weight = fix.fontWeight || (fix.bold ? 800 : 500);
    let fontPx = Math.max((fix.fontSizePercent / 100) * H, bh * 0.92) * fix.fontScale;
    fontPx = Math.min(fontPx, bh * 1.05 * fix.fontScale);
    const setFont = () => { ctx.font = `${weight} ${fontPx}px ${FONT_STACK}`; };
    setFont();
    const maxWidth = bw * 1.04;
    let textWidth = ctx.measureText(draw.text).width;
    if (textWidth > maxWidth && textWidth > 0) {
      fontPx *= maxWidth / textWidth;
      setFont();
    }

    ctx.fillStyle = fix.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.fillText(draw.text, bx + bw / 2, by + bh / 2 + fontPx * 0.03);

    if (guides) {
      ctx.save();
      ctx.strokeStyle = '#e8590c';
      ctx.lineWidth = Math.max(2, W / 400);
      ctx.setLineDash([10, 7]);
      ctx.strokeRect(coverX, coverY, coverW, coverH);
      ctx.setLineDash([]);
      const r = Math.max(14, W / 55);
      ctx.fillStyle = '#e8590c';
      ctx.beginPath();
      ctx.arc(coverX, coverY, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${r * 1.1}px ${FONT_STACK}`;
      ctx.direction = 'ltr';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), coverX, coverY + 1);
      ctx.restore();
    }
  });
}

function drawPreview() {
  if (!state.image) return;
  try {
    renderToCanvas(els.previewCanvas, { guides: els.showGuides.checked });
  } catch (err) {
    console.error(err);
    setStatus('לא הצלחנו להציג את התמונה. נסו להעלות אותה שוב.', 'error');
  }
}
els.showGuides.addEventListener('change', drawPreview);

// ---------- drag fixes on the preview ----------
let drag = null;
function canvasPoint(e) {
  const rect = els.previewCanvas.getBoundingClientRect();
  return {
    xPct: ((e.clientX - rect.left) / rect.width) * 100,
    yPct: ((e.clientY - rect.top) / rect.height) * 100,
  };
}
els.previewCanvas.addEventListener('pointerdown', (e) => {
  const p = canvasPoint(e);
  // Topmost (last) enabled fix containing the point wins.
  for (let i = state.fixes.length - 1; i >= 0; i--) {
    const f = state.fixes[i];
    if (!f.enabled) continue;
    const b = effectiveDraw(f).box;
    if (p.xPct >= b.x - 1 && p.xPct <= b.x + b.width + 1 &&
        p.yPct >= b.y - 1 && p.yPct <= b.y + b.height + 1) {
      drag = { fix: f, box: b, dx: p.xPct - b.x, dy: p.yPct - b.y };
      els.previewCanvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      break;
    }
  }
});
els.previewCanvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = canvasPoint(e);
  drag.box.x = clamp(p.xPct - drag.dx, 0, 100 - drag.box.width);
  drag.box.y = clamp(p.yPct - drag.dy, 0, 100 - drag.box.height);
  drawPreview();
});
['pointerup', 'pointercancel'].forEach((ev) =>
  els.previewCanvas.addEventListener(ev, () => {
    if (drag) { applySampledColors(drag.fix); renderFixesList(); drawPreview(); }
    drag = null;
  }));

// ---------- export ----------
function exportBlob(type, quality) {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    renderToCanvas(canvas, { guides: false });
    canvas.toBlob(resolve, type, quality);
  });
}
async function download(type, ext, quality) {
  if (!state.image) return;
  let blob;
  try { blob = await exportBlob(type, quality); }
  catch (err) { console.error(err); setStatus('ההורדה נכשלה. נסו שוב.', 'error'); return; }
  if (!blob) { setStatus('ההורדה נכשלה. נסו שוב.', 'error'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${state.fileName}-מתוקן.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  setStatus('התמונה המתוקנת ירדה למכשיר 🎉', 'ok');
}
els.downloadPngBtn.addEventListener('click', () => download('image/png', 'png'));
els.downloadJpgBtn.addEventListener('click', () => download('image/jpeg', 'jpg', 0.92));

if (navigator.canShare) {
  els.shareBtn.classList.remove('hidden');
  els.shareBtn.addEventListener('click', async () => {
    const blob = await exportBlob('image/png');
    const file = new File([blob], `${state.fileName}-מתוקן.png`, { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'מודעה מתוקנת' }); } catch { /* user cancelled */ }
    }
  });
}
