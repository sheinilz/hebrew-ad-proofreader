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
  fixes: [],          // {original, corrected, reason, box{x,y,width,height %}, textColor, bgColor, fontSizePercent, bold, enabled, fontScale}
};

const FONT_STACK = '"Segoe UI", system-ui, Arial, sans-serif';

// ---------- helpers ----------
function setStatus(text, kind = 'info') {
  els.statusBanner.textContent = text;
  els.statusBanner.className = `status-banner ${kind}`;
}
function hideStatus() { els.statusBanner.className = 'status-banner hidden'; }
function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
function validHex(c, fallback) {
  return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim()) ? c.trim() : fallback;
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
    els.resultCard.classList.add('hidden');
    els.fileMeta.textContent = `${name || 'תמונה'} · ${img.naturalWidth}×${img.naturalHeight}`;
    els.fileMeta.classList.remove('hidden');
    els.analyzeBtn.disabled = false;
    setStatus('התמונה נטענה. לחצו על "סריקת שגיאות עברית".', 'ok');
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

    state.fixes = (data.fixes || []).map((f) => ({
      original: f.original || '',
      corrected: f.corrected || '',
      reason: f.reason || '',
      box: {
        x: clamp(Number(f.box?.x) || 10, 0, 98),
        y: clamp(Number(f.box?.y) || 10, 0, 98),
        width: clamp(Number(f.box?.width) || 30, 2, 100),
        height: clamp(Number(f.box?.height) || 6, 1, 100),
      },
      textColor: validHex(f.textColor, '#1a1a1a'),
      bgColor: validHex(f.bgColor, '#ffffff'),
      fontSizePercent: clamp(Number(f.fontSizePercent) || 4, 1, 25),
      bold: Boolean(f.bold),
      enabled: true,
      fontScale: 1,
    }));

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
    setStatus(err.message || 'משהו השתבש בסריקה. נסו שוב.', 'error');
  } finally {
    els.analyzeBtn.disabled = false;
    els.analyzeBtn.textContent = '🔍 סריקת שגיאות עברית';
  }
});

// ---------- fixes list ----------
function renderFixesList() {
  els.fixesList.innerHTML = '';
  if (state.fixes.length === 0) {
    els.fixesList.innerHTML = '<div class="no-fixes">אין תיקונים. אפשר להוסיף תיקון ידני למטה.</div>';
    return;
  }
  state.fixes.forEach((fix, i) => {
    const item = document.createElement('div');
    item.className = 'fix-item' + (fix.enabled ? '' : ' off');
    item.innerHTML = `
      <div class="fix-head">
        <span class="fix-num">${i + 1}</span>
        <span class="fix-orig"></span>
        <span class="fix-arrow">←</span>
        <input class="fix-corrected" type="text" aria-label="טקסט מתוקן" />
        <label class="switch"><input type="checkbox" class="fix-enabled" ${fix.enabled ? 'checked' : ''} /> פעיל</label>
      </div>
      <p class="fix-reason"></p>
      <div class="fix-controls">
        <label>גודל גופן <input type="range" class="fix-size" min="50" max="200" value="${Math.round(fix.fontScale * 100)}" /></label>
        <label>צבע טקסט <input type="color" class="fix-text-color" value="${fix.textColor}" /></label>
        <label>צבע רקע <input type="color" class="fix-bg-color" value="${fix.bgColor}" /></label>
      </div>`;
    item.querySelector('.fix-orig').textContent = fix.original || '(ידני)';
    item.querySelector('.fix-reason').textContent = fix.reason || '';
    const correctedInput = item.querySelector('.fix-corrected');
    correctedInput.value = fix.corrected;
    correctedInput.addEventListener('input', () => { fix.corrected = correctedInput.value; drawPreview(); });
    item.querySelector('.fix-enabled').addEventListener('change', (e) => {
      fix.enabled = e.target.checked;
      item.classList.toggle('off', !fix.enabled);
      drawPreview();
    });
    item.querySelector('.fix-size').addEventListener('input', (e) => {
      fix.fontScale = Number(e.target.value) / 100; drawPreview();
    });
    item.querySelector('.fix-text-color').addEventListener('input', (e) => { fix.textColor = e.target.value; drawPreview(); });
    item.querySelector('.fix-bg-color').addEventListener('input', (e) => { fix.bgColor = e.target.value; drawPreview(); });
    els.fixesList.appendChild(item);
  });
}

els.addFixBtn.addEventListener('click', () => {
  state.fixes.push({
    original: '', corrected: 'טקסט מתוקן', reason: 'תיקון ידני — גררו אותו למקום הנכון על התמונה.',
    box: { x: 35, y: 45, width: 30, height: 7 },
    textColor: '#1a1a1a', bgColor: '#ffffff', fontSizePercent: 4.5,
    bold: true, enabled: true, fontScale: 1,
  });
  renderFixesList();
  drawPreview();
});

// ---------- canvas rendering ----------
function renderToCanvas(canvas, { guides = false } = {}) {
  const img = state.image;
  if (!img) return;
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const W = canvas.width, H = canvas.height;

  state.fixes.forEach((fix, i) => {
    if (!fix.enabled || !fix.corrected.trim()) return;
    const bx = (fix.box.x / 100) * W;
    const by = (fix.box.y / 100) * H;
    const bw = (fix.box.width / 100) * W;
    const bh = (fix.box.height / 100) * H;
    const padX = bw * 0.06 + 4, padY = bh * 0.18 + 3;

    // Cover the erroneous text.
    ctx.fillStyle = fix.bgColor;
    ctx.fillRect(bx - padX, by - padY, bw + padX * 2, bh + padY * 2);

    // Fit font size: start from estimated size, shrink to fit box width.
    let fontPx = (fix.fontSizePercent / 100) * H * fix.fontScale;
    const setFont = () => { ctx.font = `${fix.bold ? 'bold ' : ''}${fontPx}px ${FONT_STACK}`; };
    setFont();
    const textWidth = ctx.measureText(fix.corrected).width;
    const maxWidth = bw + padX * 2;
    if (textWidth > maxWidth) {
      fontPx *= maxWidth / textWidth;
      setFont();
    }

    ctx.fillStyle = fix.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.fillText(fix.corrected, bx + bw / 2, by + bh / 2 + fontPx * 0.04);

    if (guides) {
      ctx.save();
      ctx.strokeStyle = '#e8590c';
      ctx.lineWidth = Math.max(2, W / 400);
      ctx.setLineDash([10, 7]);
      ctx.strokeRect(bx - padX, by - padY, bw + padX * 2, bh + padY * 2);
      ctx.setLineDash([]);
      const r = Math.max(14, W / 55);
      ctx.fillStyle = '#e8590c';
      ctx.beginPath();
      ctx.arc(bx - padX, by - padY, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${r * 1.1}px ${FONT_STACK}`;
      ctx.direction = 'ltr';
      ctx.fillText(String(i + 1), bx - padX, by - padY + 1);
      ctx.restore();
    }
  });
}

function drawPreview() {
  if (!state.image) return;
  renderToCanvas(els.previewCanvas, { guides: els.showGuides.checked });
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
    if (p.xPct >= f.box.x - 1 && p.xPct <= f.box.x + f.box.width + 1 &&
        p.yPct >= f.box.y - 1 && p.yPct <= f.box.y + f.box.height + 1) {
      drag = { fix: f, dx: p.xPct - f.box.x, dy: p.yPct - f.box.y };
      els.previewCanvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      break;
    }
  }
});
els.previewCanvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = canvasPoint(e);
  drag.fix.box.x = clamp(p.xPct - drag.dx, 0, 100 - drag.fix.box.width);
  drag.fix.box.y = clamp(p.yPct - drag.dy, 0, 100 - drag.fix.box.height);
  drawPreview();
});
['pointerup', 'pointercancel'].forEach((ev) =>
  els.previewCanvas.addEventListener(ev, () => { drag = null; }));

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
  const blob = await exportBlob(type, quality);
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
