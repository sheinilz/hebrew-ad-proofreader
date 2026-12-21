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

const FONT_STACK = '"Segoe UI", system-ui, Arial, sans-serif';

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
// Give a fix a sampled background and a text color that is actually visible on it.
function applySampledColors(fix) {
  const sampled = sampleBackground(fix.box);
  if (sampled && fix.bgAuto !== false) fix.bgColor = sampled;
  if (fix.textAuto !== false) {
    const bg = hexToRgb(fix.bgColor);
    if (contrastRatio(hexToRgb(fix.textColor), bg) < 3) {
      fix.textColor = contrastRatio({ r: 0, g: 0, b: 0 }, bg) >= contrastRatio({ r: 255, g: 255, b: 255 }, bg)
        ? '#111111' : '#ffffff';
    }
  }
  return fix;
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
    // Generous cover so the original word is fully hidden even if the
    // model's box is a bit tight or slightly offset.
    const padX = Math.max(bw * 0.15, W * 0.008, 6);
    const padY = Math.max(bh * 0.35, H * 0.006, 4);
    const coverX = Math.max(0, bx - padX), coverY = Math.max(0, by - padY);
    const coverW = Math.min(W - coverX, bw + padX * 2);
    const coverH = Math.min(H - coverY, bh + padY * 2);

    ctx.fillStyle = fix.bgColor;
    ctx.fillRect(coverX, coverY, coverW, coverH);

    // Font: at least ~85% of the box height so it is clearly visible,
    // grow to fill the box width, but never absurdly taller than the box.
    let fontPx = Math.max((fix.fontSizePercent / 100) * H, bh * 0.85) * fix.fontScale;
    fontPx = Math.max(fontPx, Math.min(H * 0.02, bh)); // sane minimum
    const setFont = () => { ctx.font = `${fix.bold ? 'bold ' : ''}${fontPx}px ${FONT_STACK}`; };
    setFont();
    let textWidth = ctx.measureText(draw.text).width;
    const maxWidth = coverW * 0.98;
    if (textWidth > 0 && textWidth < maxWidth) {
      fontPx = Math.min(fontPx * (maxWidth / textWidth), bh * 1.25 * fix.fontScale);
      setFont();
      textWidth = ctx.measureText(draw.text).width;
    }
    if (textWidth > maxWidth) {
      fontPx *= maxWidth / textWidth;
      setFont();
    }

    ctx.fillStyle = fix.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.fillText(draw.text, bx + bw / 2, by + bh / 2 + fontPx * 0.04);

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
