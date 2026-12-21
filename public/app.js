const state = {
  originalDataUrl: null,
  fixedDataUrl: null,
  mimeType: 'image/png',
  fixes: [],
};

const els = {
  dropZone: document.getElementById('dropZone'),
  selectFileBtn: document.getElementById('selectFileBtn'),
  fileInput: document.getElementById('fileInput'),
  fileMeta: document.getElementById('fileMeta'),
  brandDictInput: document.getElementById('brandDictInput'),
  analyzeBtn: document.getElementById('analyzeBtn'),
  auditSection: document.getElementById('auditSection'),
  fixesList: document.getElementById('fixesList'),
  addFixBtn: document.getElementById('addFixBtn'),
  renderFixBtn: document.getElementById('renderFixBtn'),
  loadSampleBtn: document.getElementById('loadSampleBtn'),
  canvasEmptyState: document.getElementById('canvasEmptyState'),
  previewWrapper: document.getElementById('previewWrapper'),
  originalImage: document.getElementById('originalImage'),
  fixedImage: document.getElementById('fixedImage'),
  originalOverlay: document.getElementById('originalOverlay'),
  compareSlider: document.getElementById('compareSlider'),
  viewToggle: document.getElementById('viewToggle'),
  statusBanner: document.getElementById('statusBanner'),
  verificationLogs: document.getElementById('verificationLogs'),
  exportActions: document.getElementById('exportActions'),
  downloadBtn: document.getElementById('downloadBtn'),
  copyBtn: document.getElementById('copyBtn'),
  shareBtn: document.getElementById('shareBtn'),
};

function setStatus(message, isError = false) {
  els.statusBanner.textContent = message;
  els.statusBanner.classList.remove('hidden', 'error');
  if (isError) els.statusBanner.classList.add('error');
}

function loadImageFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    setStatus('נא לבחור קובץ תמונה תקין.', true);
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      state.originalDataUrl = reader.result;
      state.fixedDataUrl = null;
      state.mimeType = file.type || 'image/png';

      els.fileMeta.textContent = `קובץ נטען: ${file.name} (${img.naturalWidth}×${img.naturalHeight}px)`;
      els.fileMeta.classList.remove('hidden');

      els.originalImage.src = state.originalDataUrl;
      els.fixedImage.src = state.originalDataUrl;
      els.originalOverlay.style.width = '0%';
      els.compareSlider.classList.add('hidden');
      els.viewToggle.classList.add('hidden');
      els.exportActions.classList.add('hidden');
      els.auditSection.classList.add('hidden');
      els.verificationLogs.classList.add('hidden');

      els.canvasEmptyState.classList.add('hidden');
      els.previewWrapper.classList.remove('hidden');
      els.analyzeBtn.disabled = false;
      setStatus('התמונה מוכנה לסריקה לשונית.');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function generateSampleAdDataUrl() {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 900;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, 900, 900);
  grad.addColorStop(0, '#1e3a8a');
  grad.addColorStop(1, '#3b82f6');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 900, 900);

  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.roundRect(120, 140, 660, 620, 32);
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.direction = 'rtl';

  ctx.font = 'bold 64px Arial';
  ctx.fillText('מבצצעים מיוחדים לקיץ!', 450, 290);

  ctx.font = 'bold 48px Arial';
  ctx.fillText('50% הנחהה על כל הקולקצייה', 450, 410);

  ctx.font = '38px Arial';
  ctx.fillText('משלוח חינם חינם עד הבית', 450, 520);

  ctx.fillStyle = '#1e3a8a';
  ctx.beginPath();
  ctx.roundRect(260, 600, 380, 90, 16);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 38px Arial';
  ctx.fillText('להזמנה לחצצו כאן', 450, 658);

  return canvas.toDataURL('image/png');
}

function renderFixesList() {
  els.fixesList.innerHTML = '';

  if (state.fixes.length === 0) {
    els.fixesList.innerHTML = '<p class="fix-reason">לא נמצאו שגיאות כתיב בתמונה.</p>';
    return;
  }

  state.fixes.forEach((item, index) => {
    const wrapper = document.createElement('div');
    wrapper.className = 'fix-item';
    wrapper.innerHTML = `
      <div class="fix-row">
        <input type="text" data-field="original" data-idx="${index}" value="${item.original}" placeholder="טקסט מקורי" />
        <input type="text" data-field="corrected" data-idx="${index}" value="${item.corrected}" placeholder="טקסט מתוקן" />
        <button type="button" class="remove-fix-btn" data-remove="${index}" title="הסר">×</button>
      </div>
      <div class="fix-reason">${item.reason} (${item.locationHint})</div>
    `;
    els.fixesList.appendChild(wrapper);
  });
}

async function analyzeImage() {
  if (!state.originalDataUrl) return;

  els.analyzeBtn.disabled = true;
  els.analyzeBtn.textContent = 'סורק טקסט בתמונה...';
  setStatus('מנתח את הטקסט העברי במודעה...');

  try {
    const brandDictionary = els.brandDictInput.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: state.originalDataUrl,
        mimeType: state.mimeType,
        brandDictionary,
      }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'שגיאה בסריקה');

    state.fixes = data.fixes || [];
    renderFixesList();
    els.auditSection.classList.remove('hidden');

    if (state.fixes.length > 0) {
      setStatus(`אותרו ${state.fixes.length} תיקונים מומלצים. ניתן לערוך אותם לפני ההפקה.`);
    } else {
      setStatus('העברית במודעה תקינה! לא נמצאו שגיאות.');
    }
  } catch (err) {
    setStatus(`שגיאה: ${err.message}`, true);
  } finally {
    els.analyzeBtn.disabled = false;
    els.analyzeBtn.textContent = 'סרוק שגיאות עברית';
  }
}

async function renderFixedImage() {
  if (!state.originalDataUrl || state.fixes.length === 0) return;

  els.renderFixBtn.disabled = true;
  els.renderFixBtn.textContent = 'מתקן תמונה ומאמת RTL...';
  setStatus('מבצע עריכה ממוקדת ואימות כיווניות אותיות...');

  try {
    const response = await fetch('/api/fix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: state.originalDataUrl,
        mimeType: state.mimeType,
        fixes: state.fixes,
      }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'שגיאה בהפקת התמונה');

    state.fixedDataUrl = data.imageBase64;
    els.fixedImage.src = state.fixedDataUrl;
    els.originalOverlay.style.width = '50%';
    els.compareSlider.value = 50;
    els.compareSlider.classList.remove('hidden');
    els.viewToggle.classList.remove('hidden');
    els.exportActions.classList.remove('hidden');

    syncCompareOverlayWidth();

    if (Array.isArray(data.verificationLogs)) {
      els.verificationLogs.innerHTML = data.verificationLogs
        .map(
          (log) =>
            `<li>סבב ${log.attempt}: ${log.passed ? 'אימות RTL עבר בהצלחה' : 'זוהה חוסר דיוק, בוצע תיקון חוזר'} — ${log.note}</li>`
        )
        .join('');
      els.verificationLogs.classList.remove('hidden');
    }

    setStatus('התמונה תוקנה בהצלחה ומוכנה להורדה.');
  } catch (err) {
    setStatus(`שגיאה: ${err.message}`, true);
  } finally {
    els.renderFixBtn.disabled = false;
    els.renderFixBtn.textContent = 'הפק תמונה מתוקנת';
  }
}

function syncCompareOverlayWidth() {
  const containerWidth = els.fixedImage.clientWidth;
  if (containerWidth > 0) {
    els.originalImage.style.width = `${containerWidth}px`;
  }
}

async function dataUrlToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

// Event Listeners
els.selectFileBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  els.fileInput.value = '';
  els.fileInput.click();
});

els.dropZone.addEventListener('click', () => {
  els.fileInput.value = '';
  els.fileInput.click();
});

els.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) loadImageFile(file);
});

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});

els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('dragover');
});

els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) loadImageFile(file);
});

window.addEventListener('paste', (e) => {
  const item = Array.from(e.clipboardData?.items || []).find((i) =>
    i.type.startsWith('image/')
  );
  if (item) {
    const file = item.getAsFile();
    if (file) loadImageFile(file);
  }
});

els.loadSampleBtn.addEventListener('click', async () => {
  const dataUrl = generateSampleAdDataUrl();
  const blob = await dataUrlToBlob(dataUrl);
  const sampleFile = new File([blob], 'sample-ai-ad.png', { type: 'image/png' });
  loadImageFile(sampleFile);
});

els.fixesList.addEventListener('input', (e) => {
  const idx = Number(e.target.dataset.idx);
  const field = e.target.dataset.field;
  if (!Number.isNaN(idx) && field && state.fixes[idx]) {
    state.fixes[idx][field] = e.target.value;
  }
});

els.fixesList.addEventListener('click', (e) => {
  const removeIdx = e.target.dataset.remove;
  if (removeIdx !== undefined) {
    state.fixes.splice(Number(removeIdx), 1);
    renderFixesList();
  }
});

els.addFixBtn.addEventListener('click', () => {
  state.fixes.push({
    original: '',
    corrected: '',
    reason: 'תיקון ידני',
    locationHint: 'טקסט במודעה',
  });
  renderFixesList();
});

els.analyzeBtn.addEventListener('click', analyzeImage);
els.renderFixBtn.addEventListener('click', renderFixedImage);

els.compareSlider.addEventListener('input', (e) => {
  els.originalOverlay.style.width = `${e.target.value}%`;
});

window.addEventListener('resize', syncCompareOverlayWidth);

els.viewToggle.addEventListener('click', (e) => {
  const mode = e.target.dataset.mode;
  if (!mode) return;
  document.querySelectorAll('.toggle-btn').forEach((b) => b.classList.remove('active'));
  e.target.classList.add('active');

  if (mode === 'fixed') {
    els.originalOverlay.classList.add('hidden');
    els.compareSlider.classList.add('hidden');
  } else {
    els.originalOverlay.classList.remove('hidden');
    els.compareSlider.classList.remove('hidden');
  }
});

els.downloadBtn.addEventListener('click', async () => {
  if (!state.fixedDataUrl) return;
  const blob = await dataUrlToBlob(state.fixedDataUrl);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fixed-hebrew-ad-${Date.now()}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

els.copyBtn.addEventListener('click', async () => {
  if (!state.fixedDataUrl) return;
  try {
    const blob = await dataUrlToBlob(state.fixedDataUrl);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    setStatus('התמונה הועתקה ללוח בהצלחה.');
  } catch {
    setStatus('הדפדפן לא תומך בהעתקת תמונה ישירה ללוח.', true);
  }
});

els.shareBtn.addEventListener('click', async () => {
  if (!state.fixedDataUrl) return;
  try {
    const blob = await dataUrlToBlob(state.fixedDataUrl);
    const file = new File([blob], 'fixed-hebrew-ad.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        files: [file],
        title: 'מודעה מתוקנת',
      });
    } else {
      window.open(state.fixedDataUrl, '_blank');
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      setStatus('לא ניתן לפתוח את תפריט השיתוף במכשיר זה.', true);
    }
  }
});
