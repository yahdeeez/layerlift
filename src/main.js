import './style.css';
import { splitImageIntoRegions } from './segment.js';
import { splitMatte } from './objects.js';
import { downloadPsd, downloadMergedPng, downloadLayersZip } from './export.js';

const MAX_DIMENSION = 1600;

const EYE_OPEN =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 5c7 0 11 7 11 7a21.77 21.77 0 0 1-3.17 4.31"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

// ---- DOM ----
const stage = document.getElementById('stage');
const empty = document.getElementById('empty');
const view = document.getElementById('view');
const status = document.getElementById('status');
const busy = document.getElementById('busy');
const busyText = document.getElementById('busyText');
const toast = document.getElementById('toast');

const fileInput = document.getElementById('fileInput');
const openBtn = document.getElementById('openBtn');
const demoBtn = document.getElementById('demoBtn');
const emptyOpenBtn = document.getElementById('emptyOpenBtn');
const emptyDemoBtn = document.getElementById('emptyDemoBtn');
const exportPsdBtn = document.getElementById('exportPsdBtn');
const exportPngBtn = document.getElementById('exportPngBtn');
const exportZipBtn = document.getElementById('exportZipBtn');

const colorsInput = document.getElementById('colorsInput');
const colorsOut = document.getElementById('colorsOut');
const maxLayersInput = document.getElementById('maxLayersInput');
const maxLayersOut = document.getElementById('maxLayersOut');
const resplitBtn = document.getElementById('resplitBtn');
const modeColors = document.getElementById('modeColors');
const modeObjects = document.getElementById('modeObjects');
const modeText = document.getElementById('modeText');
const colorSettings = document.getElementById('colorSettings');
const objectSettings = document.getElementById('objectSettings');
const textSettings = document.getElementById('textSettings');
const objectModelInput = document.getElementById('objectModelInput');
const objectModelNote = document.getElementById('objectModelNote');
const objectModelTip = document.getElementById('objectModelTip');
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const toolMove = document.getElementById('toolMove');
const toolBrush = document.getElementById('toolBrush');
const toolEraser = document.getElementById('toolEraser');
const brushControls = document.getElementById('brushControls');
const brushColorField = document.getElementById('brushColorField');
const brushSizeInput = document.getElementById('brushSizeInput');
const brushSizeOut = document.getElementById('brushSizeOut');
const brushColorInput = document.getElementById('brushColorInput');

const layerCount = document.getElementById('layerCount');
const opacityInput = document.getElementById('opacityInput');
const opacityOut = document.getElementById('opacityOut');
const upBtn = document.getElementById('upBtn');
const downBtn = document.getElementById('downBtn');
const dupBtn = document.getElementById('dupBtn');
const deleteBtn = document.getElementById('deleteBtn');
const layerList = document.getElementById('layerList');

const viewCtx = view.getContext('2d');

// ---- State ----
const state = {
  mode: 'colors', // 'colors', 'objects' or 'text'
  sourceCanvas: null,
  width: 0,
  height: 0,
  layers: [], // bottom -> top
  selectedId: null,
  drag: null,
  tool: 'move', // 'move' | 'brush' | 'eraser'
  brushSize: 24,
  brushColor: '#ffffff',
  stroke: null,
  busy: false,
};

let layerIdCounter = 1;
let toastTimer = 0;

// ---- Small helpers ----
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3400);
}

function setBusy(on, text) {
  state.busy = on;
  busy.hidden = !on;
  if (text) busyText.textContent = text;
}

function getSelectedLayer() {
  return state.layers.find((layer) => layer.id === state.selectedId) || null;
}

// ---- Object model descriptions ----
const OBJECT_MODEL_INFO = {
  subject: {
    note: 'Finds the background and the main subjects with an AI model that runs in your browser. No upload, no account. First use downloads about 45 MB; after that it is cached.',
    tip: 'Best with photos that have a clear subject, such as a person, animal or object.',
    busy: 'Finding subjects in the image…',
    button: 'Find subjects again',
  },
  clothes: {
    note: 'Finds named parts: hair, face, upper clothes, pants, dress, shoes, bag and more. Runs in your browser with no upload and no account. First use downloads about 30 MB; after that it is cached.',
    tip: 'Works best on photos of people who fill much of the frame.',
    busy: 'Splitting clothes and body parts…',
    button: 'Split by clothes',
  },
  scene: {
    note: 'Finds scene classes such as sky, mountain, ground, building, tree or person. Runs in your browser with no upload and no account. First use downloads about 5 MB; after that it is cached.',
    tip: 'Works on outdoor scenes, rooms and street photos. A small scene model can be rough on fine details.',
    busy: 'Splitting scene classes…',
    button: 'Split by scene',
  },
};

function currentObjectModel() {
  return OBJECT_MODEL_INFO[objectModelInput.value] ? objectModelInput.value : 'subject';
}

// ---- Service worker: keeps model and runtime files cached across visits ----
let serviceWorkerPromise = null;

function ensureServiceWorker() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(false);
  if (!serviceWorkerPromise) {
    serviceWorkerPromise = Promise.race([
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then(() => navigator.serviceWorker.ready)
        .then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]).catch((err) => {
      console.warn('Service worker unavailable:', err);
      serviceWorkerPromise = null;
      return false;
    });
  }
  return serviceWorkerPromise;
}

// ---- History (undo / redo) ----
const history = { entries: [], index: -1, limit: 40 };

function snapshotState() {
  return {
    layers: state.layers.map((layer) => ({ ...layer })),
    selectedId: state.selectedId,
  };
}

function updateHistoryButtons() {
  const blocked = state.busy || Boolean(state.drag) || Boolean(state.stroke);
  undoBtn.disabled = blocked || history.index <= 0;
  redoBtn.disabled = blocked || history.index >= history.entries.length - 1;
}

function commitHistory() {
  history.entries = history.entries.slice(0, history.index + 1);
  history.entries.push(snapshotState());
  if (history.entries.length > history.limit) history.entries.shift();
  history.index = history.entries.length - 1;
  updateHistoryButtons();
}

function clearHistory() {
  history.entries = [];
  history.index = -1;
  updateHistoryButtons();
}

function restoreHistory() {
  const entry = history.entries[history.index];
  if (!entry) return;
  state.layers = entry.layers.map((layer) => ({ ...layer }));
  const stillThere = entry.selectedId && state.layers.some((layer) => layer.id === entry.selectedId);
  state.selectedId = stillThere
    ? entry.selectedId
    : state.layers.length
      ? state.layers[state.layers.length - 1].id
      : null;
  state.drag = null;
  state.stroke = null;
  view.classList.remove('dragging', 'painting');
  render();
  renderLayerList();
  renderControls();
}

function undo() {
  if (state.busy || state.drag || state.stroke || history.index <= 0) return;
  history.index--;
  restoreHistory();
}

function redo() {
  if (state.busy || state.drag || state.stroke || history.index >= history.entries.length - 1) return;
  history.index++;
  restoreHistory();
}

// ---- Rendering the canvas ----
function drawCheckerboard(ctx, W, H) {
  const size = Math.max(10, Math.round(Math.max(W, H) / 56));
  ctx.fillStyle = '#222735';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#2b3142';
  for (let y = 0; y < H; y += size) {
    for (let x = 0; x < W; x += size) {
      if (((x / size + y / size) | 0) % 2 === 0) ctx.fillRect(x, y, size, size);
    }
  }
}

function render() {
  if (!state.sourceCanvas || !view.width) return;
  viewCtx.setTransform(1, 0, 0, 1, 0, 0);
  viewCtx.globalAlpha = 1;
  viewCtx.clearRect(0, 0, view.width, view.height);
  drawCheckerboard(viewCtx, view.width, view.height);
  for (const layer of state.layers) {
    if (!layer.visible || layer.opacity === 0) continue;
    viewCtx.globalAlpha = layer.opacity;
    viewCtx.drawImage(layer.canvas, layer.x, layer.y);
  }
  viewCtx.globalAlpha = 1;
  updateStatus();
}

function updateStatus() {
  if (!state.sourceCanvas) {
    status.hidden = true;
    return;
  }
  status.hidden = false;
  const parts = [
    `${state.width} × ${state.height} px`,
    `${state.layers.length} layer${state.layers.length === 1 ? '' : 's'}`,
  ];
  const selected = getSelectedLayer();
  if (selected) parts.push(`selected: ${selected.name}`);
  status.textContent = parts.join(' · ');
}

// ---- Layer list UI ----
function drawThumb(canvas, layer) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / layer.canvas.width, canvas.height / layer.canvas.height);
  const w = layer.canvas.width * scale;
  const h = layer.canvas.height * scale;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

function renderLayerList() {
  layerList.replaceChildren();
  layerCount.textContent = String(state.layers.length);

  if (state.layers.length === 0) {
    const emptyItem = document.createElement('li');
    emptyItem.className = 'layer-empty';
    const buttonName = getResplitLabel();
    emptyItem.textContent = state.sourceCanvas ? `No layers. Press "${buttonName}".` : 'No image loaded yet.';
    layerList.append(emptyItem);
    return;
  }

  // Show the top layer first, like Photoshop does.
  for (const layer of [...state.layers].reverse()) {
    const li = document.createElement('li');
    li.className = 'layer' + (layer.id === state.selectedId ? ' selected' : '');
    li.dataset.id = String(layer.id);

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye' + (layer.visible ? '' : ' off');
    eye.title = layer.visible ? 'Hide layer' : 'Show layer';
    eye.setAttribute('aria-label', eye.title);
    eye.innerHTML = layer.visible ? EYE_OPEN : EYE_CLOSED;
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      layer.visible = !layer.visible;
      render();
      renderLayerList();
      commitHistory();
    });

    const thumb = document.createElement('canvas');
    thumb.className = 'thumb';
    thumb.width = 48;
    thumb.height = 48;
    drawThumb(thumb, layer);

    const info = document.createElement('div');
    info.className = 'layer-info';

    const name = document.createElement('div');
    name.className = 'layer-name';
    name.textContent = layer.name;
    name.title = 'Double-click to rename';
    name.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startRename(layer, name);
    });

    const meta = document.createElement('div');
    meta.className = 'layer-meta';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = `rgb(${layer.color[0]}, ${layer.color[1]}, ${layer.color[2]})`;
    const area = state.width * state.height;
    const percent = Math.max(1, Math.round((layer.area / area) * 100));
    const metaText = document.createElement('span');
    metaText.textContent = `${percent}% of image · ${layer.canvas.width} × ${layer.canvas.height}`;
    meta.append(swatch, metaText);

    info.append(name, meta);
    li.append(eye, thumb, info);
    li.addEventListener('click', () => selectLayer(layer.id));
    layerList.append(li);
  }
}

function startRename(layer, nameEl) {
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = layer.name;
  input.maxLength = 40;
  input.setAttribute('aria-label', 'Layer name');
  nameEl.replaceWith(input);
  input.focus();
  input.select();

  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    let changed = false;
    if (save) {
      const value = input.value.trim();
      if (value && value.slice(0, 40) !== layer.name) {
        layer.name = value.slice(0, 40);
        changed = true;
      }
    }
    renderLayerList();
    updateStatus();
    if (changed) commitHistory();
  };

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
}

function renderControls() {
  const layer = getSelectedLayer();
  const hasLayer = Boolean(layer);
  const index = layer ? state.layers.indexOf(layer) : -1;

  opacityInput.disabled = !hasLayer;
  if (layer) {
    const percent = Math.round(layer.opacity * 100);
    opacityInput.value = String(percent);
    opacityOut.textContent = `${percent}%`;
  } else {
    opacityOut.textContent = '—';
  }

  upBtn.disabled = !hasLayer || index === state.layers.length - 1;
  downBtn.disabled = !hasLayer || index === 0;
  dupBtn.disabled = !hasLayer;
  deleteBtn.disabled = !hasLayer;

  resplitBtn.disabled = !state.sourceCanvas || state.busy;
  const hasLayers = state.layers.length > 0;
  exportPsdBtn.disabled = !hasLayers;
  exportPngBtn.disabled = !hasLayers;
  exportZipBtn.disabled = !hasLayers;
  updateHistoryButtons();
}

function syncSelectionUI() {
  for (const el of layerList.querySelectorAll('.layer')) {
    el.classList.toggle('selected', el.dataset.id === String(state.selectedId));
  }
  renderControls();
  updateStatus();
}

function selectLayer(id) {
  if (state.selectedId === id) return;
  state.selectedId = id;
  // Update classes in place (no rebuild) so double-click to rename still works.
  syncSelectionUI();
}

// ---- Layer actions ----
function moveSelected(delta) {
  const layer = getSelectedLayer();
  if (!layer) return;
  const index = state.layers.indexOf(layer);
  const next = index + delta;
  if (next < 0 || next >= state.layers.length) return;
  state.layers[index] = state.layers[next];
  state.layers[next] = layer;
  render();
  renderLayerList();
  renderControls();
  commitHistory();
}

function duplicateSelected() {
  const layer = getSelectedLayer();
  if (!layer) return;
  const canvas = document.createElement('canvas');
  canvas.width = layer.canvas.width;
  canvas.height = layer.canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(layer.canvas, 0, 0);

  const copy = {
    id: layerIdCounter++,
    name: `${layer.name} copy`.slice(0, 40),
    visible: layer.visible,
    opacity: layer.opacity,
    canvas,
    ctx,
    x: layer.x,
    y: layer.y,
    area: layer.area,
    color: layer.color,
  };
  const index = state.layers.indexOf(layer);
  state.layers.splice(index + 1, 0, copy);
  state.selectedId = copy.id;
  render();
  renderLayerList();
  renderControls();
  commitHistory();
}

function deleteSelected() {
  const layer = getSelectedLayer();
  if (!layer) return;
  const index = state.layers.indexOf(layer);
  state.layers.splice(index, 1);
  const next = state.layers[Math.min(index, state.layers.length - 1)] || null;
  state.selectedId = next ? next.id : null;
  render();
  renderLayerList();
  renderControls();
  commitHistory();
}

// ---- Image loading and splitting ----
function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that image file.'));
    };
    img.src = url;
  });
}

function setSourceFromImage(source) {
  const sw = source.naturalWidth || source.width;
  const sh = source.naturalHeight || source.height;
  if (!sw || !sh) throw new Error('That image has no size.');

  const scale = Math.min(1, MAX_DIMENSION / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);

  state.sourceCanvas = canvas;
  state.width = w;
  state.height = h;
  state.layers = [];
  state.selectedId = null;
  state.drag = null;
  state.stroke = null;
  clearHistory();

  view.width = w;
  view.height = h;
  view.hidden = false;
  empty.hidden = true;

  render();
  renderLayerList();
  renderControls();
}

// regionIds maps each pixel to a region id; names is optional (default "Layer N").
function buildLayers(result, original, names = null) {
  const { width: W, height: H, regionIds, regions } = result;
  const N = W * H;

  // Biggest region first: that becomes the bottom layer (usually the background).
  const sorted = regions.slice().sort((a, b) => b.area - a.area);
  const items = sorted.map((region) => {
    const canvas = document.createElement('canvas');
    canvas.width = region.bounds.w;
    canvas.height = region.bounds.h;
    const ctx = canvas.getContext('2d');
    const imageData = ctx.createImageData(region.bounds.w, region.bounds.h);
    return { region, canvas, ctx, imageData };
  });
  const byRegion = new Map(items.map((item) => [item.region.id, item]));

  for (let p = 0; p < N; p++) {
    const rid = regionIds[p];
    if (rid < 0) continue;
    const item = byRegion.get(rid);
    if (!item) continue;
    const { bounds } = item.region;
    const x = p % W;
    const y = (p - x) / W;
    const dst = ((y - bounds.y) * bounds.w + (x - bounds.x)) * 4;
    const src = p * 4;
    const d = item.imageData.data;
    d[dst] = original[src];
    d[dst + 1] = original[src + 1];
    d[dst + 2] = original[src + 2];
    d[dst + 3] = original[src + 3];
  }

  return items.map((item, index) => {
    item.ctx.putImageData(item.imageData, 0, 0);
    const { region, canvas, ctx } = item;
    return {
      id: layerIdCounter++,
      name: names ? names[region.id] : `Layer ${index + 1}`,
      visible: true,
      opacity: 1,
      canvas,
      ctx,
      x: region.bounds.x,
      y: region.bounds.y,
      area: region.area,
      color: region.color,
    };
  });
}

function applyLayers(layers) {
  state.layers = layers;
  state.selectedId = layers.length ? layers[layers.length - 1].id : null;
  state.drag = null;
  state.stroke = null;
  render();
  renderLayerList();
  renderControls();
  commitHistory();
}

// Keeps the image visible if a split fails and no layers exist.
function ensureFallbackLayer() {
  if (state.layers.length || !state.sourceCanvas) return;
  const canvas = document.createElement('canvas');
  canvas.width = state.width;
  canvas.height = state.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(state.sourceCanvas, 0, 0);
  const pixels = ctx.getImageData(0, 0, state.width, state.height).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const step = Math.max(1, Math.floor(pixels.length / 4 / 4000)) * 4;
  for (let i = 0; i < pixels.length; i += step) {
    if (pixels[i + 3] < 16) continue;
    r += pixels[i];
    g += pixels[i + 1];
    b += pixels[i + 2];
    n++;
  }
  const color = n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [128, 128, 128];
  state.layers = [
    {
      id: layerIdCounter++,
      name: 'Original image',
      visible: true,
      opacity: 1,
      canvas,
      ctx,
      x: 0,
      y: 0,
      area: state.width * state.height,
      color,
    },
  ];
  state.selectedId = state.layers[0].id;
  state.drag = null;
  state.stroke = null;
  render();
  renderLayerList();
  renderControls();
  commitHistory();
}

function runColorSplit() {
  const ctx = state.sourceCanvas.getContext('2d', { willReadFrequently: true });
  const imageData = ctx.getImageData(0, 0, state.width, state.height);
  const result = splitImageIntoRegions(imageData, {
    colors: Number(colorsInput.value),
    maxLayers: Number(maxLayersInput.value),
  });
  const layers = buildLayers(result, imageData.data);
  applyLayers(layers);
  return layers.length;
}

// ---- Object mode: local background-removal model in a Web Worker ----
let objectWorker = null;
let objectRequestId = 0;
let pendingObjectRequest = null;

function getObjectWorker() {
  if (objectWorker) return objectWorker;
  objectWorker = new Worker(new URL('./objectWorker.js', import.meta.url), { type: 'module' });
  objectWorker.addEventListener('message', (event) => {
    const msg = event.data;
    const pending = pendingObjectRequest;
    if (!pending || msg.id !== pending.id) return;
    if (msg.type === 'progress') {
      const pct = Math.max(0, Math.min(100, Math.round(msg.progress || 0)));
      setBusy(true, `Loading object model… ${pct}%`);
    } else if (msg.type === 'stage') {
      if (msg.stage === 'inference') {
        setBusy(true, OBJECT_MODEL_INFO[currentObjectModel()].busy);
      } else {
        setBusy(true, 'Loading object model…');
      }
    } else if (msg.type === 'result') {
      pendingObjectRequest = null;
      pending.resolve(msg);
    } else if (msg.type === 'error') {
      pendingObjectRequest = null;
      pending.reject(new Error(msg.message || 'The object model failed.'));
    }
  });
  objectWorker.addEventListener('error', (event) => {
    const pending = pendingObjectRequest;
    if (pending) {
      pendingObjectRequest = null;
      pending.reject(new Error(event.message || 'The object worker failed.'));
    }
  });
  return objectWorker;
}

function segmentSubjects(imageData, model) {
  return new Promise((resolve, reject) => {
    const worker = getObjectWorker();
    const id = ++objectRequestId;
    pendingObjectRequest = { id, resolve, reject };
    const pixels = imageData.data.slice();
    worker.postMessage(
      { type: 'segment', id, model, width: imageData.width, height: imageData.height, pixels: pixels.buffer },
      [pixels.buffer]
    );
  });
}

// The model returns a small mask. Stretch it back to the working image size.
function resizeMatte(alpha, mw, mh, W, H) {
  const maskW = mw || W;
  const maskH = mh || H;
  const src = document.createElement('canvas');
  src.width = maskW;
  src.height = maskH;
  const sctx = src.getContext('2d');
  const img = sctx.createImageData(maskW, maskH);
  for (let i = 0; i < alpha.length; i++) {
    const o = i * 4;
    img.data[o] = 255;
    img.data[o + 1] = 255;
    img.data[o + 2] = 255;
    img.data[o + 3] = alpha[i];
  }
  sctx.putImageData(img, 0, 0);

  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d', { willReadFrequently: true });
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(src, 0, 0, W, H);

  const data = octx.getImageData(0, 0, W, H).data;
  const matte = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) matte[i] = data[i * 4 + 3];
  return matte;
}

// Remove faint haze at the ends of the mask so wide areas stay fully solid.
function cleanMatte(matte) {
  for (let i = 0; i < matte.length; i++) {
    const v = matte[i];
    matte[i] = v <= 8 ? 0 : v >= 247 ? 255 : v;
  }
}

// Make layers from a mask: Background (alpha = 255 - mask) and Subject 1..n (alpha = mask).
// Soft edges are split between both layers, so the stack still looks like the source.
function buildObjectLayers(regionIds, matte, original, subjectCount) {
  const W = state.width;
  const H = state.height;
  const N = W * H;
  const regionTotal = subjectCount + 1;

  const area = new Int32Array(regionTotal);
  const sumR = new Float64Array(regionTotal);
  const sumG = new Float64Array(regionTotal);
  const sumB = new Float64Array(regionTotal);
  const minX = new Int32Array(regionTotal).fill(W);
  const minY = new Int32Array(regionTotal).fill(H);
  const maxX = new Int32Array(regionTotal).fill(-1);
  const maxY = new Int32Array(regionTotal).fill(-1);

  const add = (rid, x, y, r, g, b) => {
    area[rid]++;
    sumR[rid] += r;
    sumG[rid] += g;
    sumB[rid] += b;
    if (x < minX[rid]) minX[rid] = x;
    if (x > maxX[rid]) maxX[rid] = x;
    if (y < minY[rid]) minY[rid] = y;
    if (y > maxY[rid]) maxY[rid] = y;
  };

  for (let p = 0; p < N; p++) {
    const o = p * 4;
    if (original[o + 3] < 16) continue;
    const x = p % W;
    const y = (p - x) / W;
    const rid = regionIds[p];
    const r = original[o];
    const g = original[o + 1];
    const b = original[o + 2];
    const bgAlpha = rid === 0 ? 255 : 255 - matte[p];
    if (bgAlpha > 0) add(0, x, y, r, g, b);
    if (rid > 0 && matte[p] > 0) add(rid, x, y, r, g, b);
  }

  const items = [];
  for (let rid = 0; rid < regionTotal; rid++) {
    if (area[rid] === 0) continue;
    const bounds = {
      x: minX[rid],
      y: minY[rid],
      w: maxX[rid] - minX[rid] + 1,
      h: maxY[rid] - minY[rid] + 1,
    };
    const canvas = document.createElement('canvas');
    canvas.width = bounds.w;
    canvas.height = bounds.h;
    const ctx = canvas.getContext('2d');
    const imageData = ctx.createImageData(bounds.w, bounds.h);
    items.push({ rid, bounds, canvas, ctx, imageData });
  }
  const byRid = new Map(items.map((item) => [item.rid, item]));

  for (let p = 0; p < N; p++) {
    const rid = regionIds[p];
    const o = p * 4;
    const origAlpha = original[o + 3];
    if (origAlpha < 16) continue;
    const x = p % W;
    const y = (p - x) / W;

    const put = (item, alpha) => {
      if (!item || alpha <= 0) return;
      const dst = ((y - item.bounds.y) * item.bounds.w + (x - item.bounds.x)) * 4;
      const d = item.imageData.data;
      d[dst] = original[o];
      d[dst + 1] = original[o + 1];
      d[dst + 2] = original[o + 2];
      d[dst + 3] = Math.round((alpha * origAlpha) / 255);
    };

    if (rid === 0) {
      put(byRid.get(0), 255);
    } else {
      put(byRid.get(0), 255 - matte[p]);
      put(byRid.get(rid), matte[p]);
    }
  }

  const layers = [];
  for (let rid = 0; rid < regionTotal; rid++) {
    const item = byRid.get(rid);
    if (!item) continue;
    item.ctx.putImageData(item.imageData, 0, 0);
    layers.push({
      id: layerIdCounter++,
      name: rid === 0 ? 'Background' : `Subject ${rid}`,
      visible: true,
      opacity: 1,
      canvas: item.canvas,
      ctx: item.ctx,
      x: item.bounds.x,
      y: item.bounds.y,
      area: area[rid],
      color: [
        Math.round(sumR[rid] / area[rid]),
        Math.round(sumG[rid] / area[rid]),
        Math.round(sumB[rid] / area[rid]),
      ],
    });
  }

  return { layers, hasBackground: layers.length > 0 && layers[0].name === 'Background' };
}

// ---- Object mode: named class layers (clothes, scene classes) ----
function cleanLabel(label) {
  const text = String(label || 'Object')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Object';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Measure each named region (size, bounds, average color) and build its layers.
function buildNamedRegions(regionIds, names, original) {
  const W = state.width;
  const H = state.height;
  const N = W * H;
  const total = names.length;

  const area = new Int32Array(total);
  const sumR = new Float64Array(total);
  const sumG = new Float64Array(total);
  const sumB = new Float64Array(total);
  const minX = new Int32Array(total).fill(W);
  const minY = new Int32Array(total).fill(H);
  const maxX = new Int32Array(total).fill(-1);
  const maxY = new Int32Array(total).fill(-1);

  for (let p = 0; p < N; p++) {
    const rid = regionIds[p];
    if (rid < 0) continue;
    const o = p * 4;
    if (original[o + 3] < 16) continue;
    area[rid]++;
    sumR[rid] += original[o];
    sumG[rid] += original[o + 1];
    sumB[rid] += original[o + 2];
    const x = p % W;
    const y = (p - x) / W;
    if (x < minX[rid]) minX[rid] = x;
    if (x > maxX[rid]) maxX[rid] = x;
    if (y < minY[rid]) minY[rid] = y;
    if (y > maxY[rid]) maxY[rid] = y;
  }

  const regions = [];
  for (let rid = 0; rid < total; rid++) {
    if (area[rid] === 0) continue;
    regions.push({
      id: rid,
      area: area[rid],
      color: [
        Math.round(sumR[rid] / area[rid]),
        Math.round(sumG[rid] / area[rid]),
        Math.round(sumB[rid] / area[rid]),
      ],
      bounds: {
        x: minX[rid],
        y: minY[rid],
        w: maxX[rid] - minX[rid] + 1,
        h: maxY[rid] - minY[rid] + 1,
      },
    });
  }

  return buildLayers({ width: W, height: H, regionIds, regions }, original, names);
}

// Turn class masks into named layers: each pixel goes to the class with the highest mask value.
function buildClassLayers(segments, original) {
  const W = state.width;
  const H = state.height;
  const N = W * H;
  const maxClasses = 8;
  const minArea = Math.max(300, Math.round(N * 0.004));

  const assignments = new Int16Array(N).fill(-1);
  const best = new Uint8Array(N);
  const labels = [];

  const srcCanvas = document.createElement('canvas');
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = W;
  dstCanvas.height = H;
  const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true });
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';

  for (const seg of segments) {
    const mw = Math.max(1, Math.round(seg.width));
    const mh = Math.max(1, Math.round(seg.height));
    const ch = Math.max(1, seg.channels || 1);
    const classIndex = labels.length;
    labels.push(cleanLabel(seg.label));

    srcCanvas.width = mw;
    srcCanvas.height = mh;
    const sctx = srcCanvas.getContext('2d');
    const img = sctx.createImageData(mw, mh);
    const d = img.data;
    const count = mw * mh;
    for (let i = 0; i < count; i++) {
      const v = seg.data[i * ch];
      const o = i * 4;
      d[o] = v;
      d[o + 1] = v;
      d[o + 2] = v;
      d[o + 3] = 255;
    }
    sctx.putImageData(img, 0, 0);

    dstCtx.clearRect(0, 0, W, H);
    dstCtx.drawImage(srcCanvas, 0, 0, W, H);
    const rd = dstCtx.getImageData(0, 0, W, H).data;
    for (let p = 0; p < N; p++) {
      const v = rd[p * 4];
      if (v > best[p]) {
        best[p] = v;
        assignments[p] = classIndex;
      }
    }
  }

  if (labels.length === 0) return [];

  const areaByClass = new Int32Array(labels.length);
  for (let p = 0; p < N; p++) {
    if (original[p * 4 + 3] < 16) continue;
    const c = assignments[p];
    if (c >= 0) areaByClass[c]++;
  }
  let largest = 0;
  for (let c = 1; c < labels.length; c++) {
    if (areaByClass[c] > areaByClass[largest]) largest = c;
  }

  // Keep the biggest classes; fold small or extra classes into "Other".
  const order = [];
  for (let c = 0; c < labels.length; c++) {
    if (areaByClass[c] > 0) order.push(c);
  }
  order.sort((a, b) => areaByClass[b] - areaByClass[a]);
  const kept = order.slice(0, maxClasses).filter((c, index) => index === 0 || areaByClass[c] >= minArea);

  const classToRegion = new Int32Array(labels.length).fill(-1);
  kept.forEach((c, index) => {
    classToRegion[c] = index;
  });
  const otherRegion = kept.length;

  const regionIds = new Int32Array(N).fill(-1);
  let otherUsed = false;
  for (let p = 0; p < N; p++) {
    if (original[p * 4 + 3] < 16) continue;
    let c = assignments[p];
    if (c < 0) c = largest;
    let rid = classToRegion[c];
    if (rid < 0) {
      rid = otherRegion;
      otherUsed = true;
    }
    regionIds[p] = rid;
  }

  const names = kept.map((c) => labels[c]);
  if (otherUsed) names.push('Other');
  return buildNamedRegions(regionIds, names, original);
}

async function splitColors() {
  setBusy(true, 'Splitting image into layers…');
  await nextFrame();
  try {
    const count = runColorSplit();
    showToast(`Split into ${count} layer${count === 1 ? '' : 's'}.`);
    return true;
  } catch (err) {
    console.error(err);
    ensureFallbackLayer();
    showToast('Could not split this image. Try a smaller one.', true);
    return false;
  } finally {
    setBusy(false);
    renderControls();
  }
}

async function splitObjects() {
  setBusy(true, 'Loading object model…');
  await nextFrame();
  try {
    await ensureServiceWorker();
    const modelKey = currentObjectModel();
    const imageData = state.sourceCanvas
      .getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, state.width, state.height);
    const result = await segmentSubjects(imageData, modelKey);

    setBusy(true, 'Building layers…');
    await nextFrame();

    if (result.kind === 'segments') {
      const layers = buildClassLayers(result.segments, imageData.data);
      if (!layers.length) {
        ensureFallbackLayer();
        showToast('The model found no clear parts in this image.', true);
        return false;
      }
      applyLayers(layers);
      const preview = layers
        .slice(0, 5)
        .map((layer) => layer.name)
        .join(', ');
      showToast(`Split into ${layers.length} named layers: ${preview}${layers.length > 5 ? ', …' : ''}.`);
      return true;
    }

    const matte = resizeMatte(result.alpha, result.width, result.height, state.width, state.height);
    cleanMatte(matte);
    const { regionIds, subjectCount } = splitMatte(matte, state.width, state.height);
    const built = buildObjectLayers(regionIds, matte, imageData.data, subjectCount);
    applyLayers(built.layers);

    if (subjectCount === 0) {
      showToast('No clear subject was found. The image stayed on one Background layer.');
    } else {
      const subjects = `${subjectCount} subject${subjectCount === 1 ? '' : 's'}`;
      showToast(built.hasBackground ? `Found ${subjects} and a background layer.` : `Found ${subjects} with no background.`);
    }
    return true;
  } catch (err) {
    console.error(err);
    ensureFallbackLayer();
    showToast('Could not run the object model. Check your internet connection, or use color mode.', true);
    return false;
  } finally {
    setBusy(false);
    renderControls();
  }
}

// ---- Text mode: local text line detector in a Web Worker ----
let textWorker = null;
let textRequestId = 0;
let pendingTextRequest = null;

function getTextWorker() {
  if (textWorker) return textWorker;
  textWorker = new Worker(new URL('./textWorker.js', import.meta.url), { type: 'module' });
  textWorker.addEventListener('message', (event) => {
    const msg = event.data;
    const pending = pendingTextRequest;
    if (!pending || msg.id !== pending.id) return;
    if (msg.type === 'progress') {
      const pct = Math.max(0, Math.min(100, Math.round(msg.progress || 0)));
      setBusy(true, `Loading the text model… ${pct}%`);
    } else if (msg.type === 'stage') {
      if (msg.stage === 'inference') setBusy(true, 'Finding text lines…');
      else setBusy(true, 'Loading the text model…');
    } else if (msg.type === 'result') {
      pendingTextRequest = null;
      pending.resolve(msg);
    } else if (msg.type === 'error') {
      pendingTextRequest = null;
      pending.reject(new Error(msg.message || 'The text detector failed.'));
    }
  });
  textWorker.addEventListener('error', (event) => {
    const pending = pendingTextRequest;
    if (pending) {
      pendingTextRequest = null;
      pending.reject(new Error(event.message || 'The text worker failed.'));
    }
  });
  return textWorker;
}

function detectTextLines(imageData) {
  return new Promise((resolve, reject) => {
    const worker = getTextWorker();
    const id = ++textRequestId;
    pendingTextRequest = { id, resolve, reject };
    const pixels = imageData.data.slice();
    worker.postMessage(
      { type: 'detect', id, width: imageData.width, height: imageData.height, pixels: pixels.buffer },
      [pixels.buffer]
    );
  });
}

// Each text line becomes a pixel layer cropped to its box. The bottom
// "Background" layer is the image with those boxes cut out, so the stack
// still matches the input, and hiding a line removes it from the card.
function buildTextLayers(boxes, original) {
  const W = state.width;
  const H = state.height;
  const clean = boxes.filter(
    (b) => b.w >= 1 && b.h >= 1 && b.x >= 0 && b.y >= 0 && b.x + b.w <= W && b.y + b.h <= H
  );
  if (!clean.length) return { layers: [], textCount: 0 };

  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = W;
  bgCanvas.height = H;
  const bgCtx = bgCanvas.getContext('2d', { willReadFrequently: true });
  bgCtx.putImageData(new ImageData(new Uint8ClampedArray(original), W, H), 0, 0);
  for (const box of clean) bgCtx.clearRect(box.x, box.y, box.w, box.h);

  const colorOf = (box) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    const step = Math.max(1, Math.floor((box.w * box.h) / 2000));
    for (let yy = 0; yy < box.h; yy++) {
      for (let xx = 0; xx < box.w; xx += step) {
        const o = ((box.y + yy) * W + box.x + xx) * 4;
        if (original[o + 3] < 16) continue;
        r += original[o];
        g += original[o + 1];
        b += original[o + 2];
        n++;
      }
    }
    return n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : [128, 128, 128];
  };

  const textLayers = clean.map((box, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = box.w;
    canvas.height = box.h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(state.sourceCanvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    return {
      id: layerIdCounter++,
      name: `Text line ${index + 1}`,
      visible: true,
      opacity: 1,
      canvas,
      ctx,
      x: box.x,
      y: box.y,
      area: box.w * box.h,
      color: colorOf(box),
    };
  });

  // Bottom to top: Background, then the lines in reverse so line 1 is at the
  // top of the layer list.
  const layers = [
    {
      id: layerIdCounter++,
      name: 'Background',
      visible: true,
      opacity: 1,
      canvas: bgCanvas,
      ctx: bgCtx,
      x: 0,
      y: 0,
      area: W * H,
      color: [128, 128, 128],
    },
    ...textLayers.reverse(),
  ];
  return { layers, textCount: textLayers.length };
}

async function splitText() {
  setBusy(true, 'Loading the text model…');
  await nextFrame();
  try {
    await ensureServiceWorker();
    const imageData = state.sourceCanvas
      .getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, state.width, state.height);
    const result = await detectTextLines(imageData);

    setBusy(true, 'Building layers…');
    await nextFrame();

    const built = buildTextLayers(result.boxes || [], imageData.data);
    if (!built.textCount) {
      ensureFallbackLayer();
      showToast('No text lines were found. The image stayed on one Original image layer.', true);
      return false;
    }
    applyLayers(built.layers);
    const lines = `${built.textCount} text line${built.textCount === 1 ? '' : 's'}`;
    showToast(`Found ${lines}. Each line is its own layer.`);
    return true;
  } catch (err) {
    console.error(err);
    ensureFallbackLayer();
    showToast('Could not run the text detector. Check your internet connection, or use color mode.', true);
    return false;
  } finally {
    setBusy(false);
    renderControls();
  }
}

async function splitByActiveMode({ confirmReplace = false } = {}) {
  if (!state.sourceCanvas || state.busy) return false;
  if (confirmReplace && state.layers.length && !window.confirm('Replace the current layers with a new split?')) {
    return false;
  }
  if (state.mode === 'objects') return splitObjects();
  if (state.mode === 'text') return splitText();
  return splitColors();
}

async function useSource(source, loadingText) {
  setBusy(true, loadingText);
  await nextFrame();
  try {
    setSourceFromImage(source);
    setBusy(false);
    await splitByActiveMode();
  } catch (err) {
    console.error(err);
    showToast('Could not load that image.', true);
  } finally {
    setBusy(false);
    renderControls();
  }
}

async function handleFile(file) {
  if (!file || state.busy) return;
  if (!file.type.startsWith('image/')) {
    showToast('Choose an image file (PNG, JPG or WebP).', true);
    return;
  }
  let img;
  try {
    setBusy(true, 'Opening image…');
    img = await loadImageFile(file);
  } catch (err) {
    console.error(err);
    setBusy(false);
    showToast('Could not read that image file.', true);
    return;
  }
  await useSource(img, 'Preparing image…');
}

function loadDemoPhoto() {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load the demo photo.'));
    img.src = `${import.meta.env.BASE_URL}demo-photo.jpg`;
  });
}

async function loadDemo() {
  if (state.busy) return;
  try {
    let source;
    let loadingText;
    if (state.mode === 'objects') {
      source = await loadDemoPhoto();
      loadingText = 'Loading the demo photo…';
    } else if (state.mode === 'text') {
      source = makeDemoCard();
      loadingText = 'Drawing the demo card…';
    } else {
      source = makeDemoImage();
      loadingText = 'Drawing the demo picture…';
    }
    await useSource(source, loadingText);
  } catch (err) {
    console.error(err);
    showToast('Could not load the demo picture.', true);
  }
}

function getResplitLabel() {
  if (state.mode === 'text') return 'Find text again';
  if (state.mode !== 'objects') return 'Split again';
  return OBJECT_MODEL_INFO[currentObjectModel()].button;
}

function refreshSplitUI() {
  resplitBtn.textContent = getResplitLabel();
  resplitBtn.title =
    state.mode === 'objects'
      ? 'Runs the selected local model and replaces the current layers'
      : state.mode === 'text'
        ? 'Finds text lines with the local model and replaces the current layers'
        : 'Replaces the current layers with a new split';
}

function updateObjectModelUI() {
  const info = OBJECT_MODEL_INFO[currentObjectModel()];
  objectModelNote.textContent = info.note;
  objectModelTip.textContent = info.tip;
  refreshSplitUI();
}

function setMode(mode) {
  if (state.busy || (mode !== 'colors' && mode !== 'objects' && mode !== 'text') || mode === state.mode) {
    return;
  }
  state.mode = mode;
  const colors = mode === 'colors';
  const objects = mode === 'objects';
  const text = mode === 'text';
  modeColors.classList.toggle('active', colors);
  modeObjects.classList.toggle('active', objects);
  modeText.classList.toggle('active', text);
  modeColors.setAttribute('aria-pressed', String(colors));
  modeObjects.setAttribute('aria-pressed', String(objects));
  modeText.setAttribute('aria-pressed', String(text));
  colorSettings.hidden = !colors;
  objectSettings.hidden = !objects;
  textSettings.hidden = !text;
  refreshSplitUI();
  demoBtn.textContent = text ? 'Demo card' : objects ? 'Demo photo' : 'Demo picture';
  emptyDemoBtn.textContent = text ? 'Try the demo card' : objects ? 'Try the demo photo' : 'Try the demo picture';
  renderLayerList();
}

async function runExport(label, doneMessage, action) {
  if (!state.layers.length || state.busy) return;
  setBusy(true, label);
  await nextFrame();
  try {
    await action();
    showToast(doneMessage);
  } catch (err) {
    console.error(err);
    showToast('Export failed. Try fewer layers or a smaller image.', true);
  } finally {
    setBusy(false);
    renderControls();
  }
}

// ---- Canvas pointer interaction ----
function pointerToImageF(e) {
  const rect = view.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / rect.width) * view.width,
    y: ((e.clientY - rect.top) / rect.height) * view.height,
  };
}

function pointerToImage(e) {
  const pt = pointerToImageF(e);
  return { x: Math.floor(pt.x), y: Math.floor(pt.y) };
}

function hitTest(px, py) {
  for (let i = state.layers.length - 1; i >= 0; i--) {
    const layer = state.layers[i];
    if (!layer.visible || layer.opacity === 0) continue;
    const lx = px - layer.x;
    const ly = py - layer.y;
    if (lx < 0 || ly < 0 || lx >= layer.canvas.width || ly >= layer.canvas.height) continue;
    const alpha = layer.ctx.getImageData(lx, ly, 1, 1).data[3];
    if (alpha > 8) return layer;
  }
  return null;
}

function startStroke(layer, pt, e) {
  // Copy-on-write: the old canvas stays unchanged for Undo.
  const canvas = document.createElement('canvas');
  canvas.width = layer.canvas.width;
  canvas.height = layer.canvas.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(layer.canvas, 0, 0);
  layer.canvas = canvas;
  layer.ctx = ctx;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = state.brushSize;
  if (state.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.fillStyle = 'rgba(0,0,0,1)';
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = state.brushColor;
    ctx.fillStyle = state.brushColor;
  }

  const lx = pt.x - layer.x;
  const ly = pt.y - layer.y;
  state.stroke = { layer, ctx, lastX: lx, lastY: ly };

  // A single click leaves a dot.
  ctx.beginPath();
  ctx.arc(lx, ly, Math.max(0.5, state.brushSize / 2), 0, Math.PI * 2);
  ctx.fill();

  render();
  updateHistoryButtons();
  view.setPointerCapture(e.pointerId);
  view.classList.add('painting');
  e.preventDefault();
}

view.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || state.busy) return;

  if (state.tool !== 'move') {
    const layer = getSelectedLayer();
    if (!layer) {
      showToast('Select a layer first, then paint on it.', true);
      return;
    }
    if (!layer.visible) {
      showToast('Show the selected layer before painting on it.', true);
      return;
    }
    startStroke(layer, pointerToImageF(e), e);
    return;
  }

  const { x, y } = pointerToImage(e);
  const hit = hitTest(x, y);
  if (!hit) {
    if (state.selectedId !== null) {
      state.selectedId = null;
      syncSelectionUI();
    }
    return;
  }
  state.selectedId = hit.id;
  state.drag = { layer: hit, startX: x, startY: y, originX: hit.x, originY: hit.y, moved: false };
  syncSelectionUI();
  view.setPointerCapture(e.pointerId);
  view.classList.add('dragging');
  e.preventDefault();
});

view.addEventListener('pointermove', (e) => {
  if (state.stroke) {
    const stroke = state.stroke;
    const pt = pointerToImageF(e);
    const lx = pt.x - stroke.layer.x;
    const ly = pt.y - stroke.layer.y;
    stroke.ctx.beginPath();
    stroke.ctx.moveTo(stroke.lastX, stroke.lastY);
    stroke.ctx.lineTo(lx, ly);
    stroke.ctx.stroke();
    stroke.lastX = lx;
    stroke.lastY = ly;
    render();
    return;
  }
  if (!state.drag) return;
  const { x, y } = pointerToImage(e);
  const drag = state.drag;
  const nx = drag.originX + (x - drag.startX);
  const ny = drag.originY + (y - drag.startY);
  if (drag.layer.x === nx && drag.layer.y === ny) return;
  drag.layer.x = nx;
  drag.layer.y = ny;
  drag.moved = true;
  render();
});

function endPointer(e) {
  if (state.stroke) {
    state.stroke = null;
    view.classList.remove('painting');
    if (e && view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
      view.releasePointerCapture(e.pointerId);
    }
    render();
    renderLayerList();
    renderControls();
    commitHistory();
    return;
  }
  if (!state.drag) return;
  const drag = state.drag;
  state.drag = null;
  view.classList.remove('dragging');
  if (e && view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
    view.releasePointerCapture(e.pointerId);
  }
  if (drag.moved) commitHistory();
  updateHistoryButtons();
}
view.addEventListener('pointerup', endPointer);
view.addEventListener('pointercancel', endPointer);

// ---- Keyboard ----
window.addEventListener('keydown', (e) => {
  const target = e.target;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return;
  }

  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (key === 'y') {
      e.preventDefault();
      redo();
      return;
    }
  }

  const layer = getSelectedLayer();
  if (!layer) return;
  const step = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case 'ArrowLeft':
      layer.x -= step;
      e.preventDefault();
      render();
      commitHistory();
      break;
    case 'ArrowRight':
      layer.x += step;
      e.preventDefault();
      render();
      commitHistory();
      break;
    case 'ArrowUp':
      layer.y -= step;
      e.preventDefault();
      render();
      commitHistory();
      break;
    case 'ArrowDown':
      layer.y += step;
      e.preventDefault();
      render();
      commitHistory();
      break;
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      deleteSelected();
      break;
    case 'Escape':
      endPointer(null);
      break;
    default:
      break;
  }
});

// ---- Drag and drop ----
let dragDepth = 0;
stage.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  stage.classList.add('dragover');
});
stage.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
stage.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) stage.classList.remove('dragover');
});
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  stage.classList.remove('dragover');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) handleFile(file);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// ---- Event wiring ----
function openFilePicker() {
  if (state.busy) return;
  fileInput.value = '';
  fileInput.click();
}
fileInput.addEventListener('change', () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) handleFile(file);
});
openBtn.addEventListener('click', openFilePicker);
emptyOpenBtn.addEventListener('click', openFilePicker);
demoBtn.addEventListener('click', loadDemo);
emptyDemoBtn.addEventListener('click', loadDemo);

colorsInput.addEventListener('input', () => {
  colorsOut.textContent = colorsInput.value;
});
maxLayersInput.addEventListener('input', () => {
  maxLayersOut.textContent = maxLayersInput.value;
});
modeColors.addEventListener('click', () => setMode('colors'));
modeObjects.addEventListener('click', () => setMode('objects'));
modeText.addEventListener('click', () => setMode('text'));
resplitBtn.addEventListener('click', () => {
  if (!state.busy) splitByActiveMode({ confirmReplace: true });
});
undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);

function setTool(tool) {
  const buttons = { move: toolMove, brush: toolBrush, eraser: toolEraser };
  if (!buttons[tool]) return;
  state.tool = tool;
  for (const [name, button] of Object.entries(buttons)) {
    button.classList.toggle('active', name === tool);
    button.setAttribute('aria-pressed', String(name === tool));
  }
  brushControls.hidden = tool === 'move';
  brushColorField.hidden = tool !== 'brush';
  view.dataset.tool = tool;
  view.classList.remove('dragging', 'painting');
}

toolMove.addEventListener('click', () => setTool('move'));
toolBrush.addEventListener('click', () => setTool('brush'));
toolEraser.addEventListener('click', () => setTool('eraser'));

brushSizeInput.addEventListener('input', () => {
  state.brushSize = Number(brushSizeInput.value);
  brushSizeOut.textContent = brushSizeInput.value;
});
brushColorInput.addEventListener('input', () => {
  state.brushColor = brushColorInput.value;
});

objectModelInput.addEventListener('change', () => {
  updateObjectModelUI();
  renderLayerList();
});

opacityInput.addEventListener('input', () => {
  const layer = getSelectedLayer();
  if (!layer) return;
  layer.opacity = Number(opacityInput.value) / 100;
  opacityOut.textContent = `${opacityInput.value}%`;
  render();
});
opacityInput.addEventListener('change', () => {
  if (getSelectedLayer()) commitHistory();
});

upBtn.addEventListener('click', () => moveSelected(1));
downBtn.addEventListener('click', () => moveSelected(-1));
dupBtn.addEventListener('click', duplicateSelected);
deleteBtn.addEventListener('click', deleteSelected);

exportPsdBtn.addEventListener('click', () =>
  runExport('Writing PSD file…', 'Saved layers.psd.', () =>
    downloadPsd(state.layers, state.width, state.height, 'layers.psd')
  )
);
exportPngBtn.addEventListener('click', () =>
  runExport('Writing PNG file…', 'Saved merged.png.', () =>
    downloadMergedPng(state.layers, state.width, state.height, 'merged.png')
  )
);
exportZipBtn.addEventListener('click', () =>
  runExport('Zipping layer PNGs…', 'Saved layers.zip.', () =>
    downloadLayersZip(state.layers, state.width, state.height, 'layers.zip')
  )
);

// ---- Demo picture (flat shapes, good for showing how splitting works) ----
function makeDemoImage() {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 640;
  const ctx = canvas.getContext('2d');

  // Sky
  ctx.fillStyle = '#7cc4f5';
  ctx.fillRect(0, 0, 960, 640);

  // Sun
  ctx.fillStyle = '#ffd447';
  ctx.beginPath();
  ctx.arc(770, 115, 62, 0, Math.PI * 2);
  ctx.fill();

  // Clouds
  ctx.fillStyle = '#ffffff';
  drawCloud(ctx, 170, 120, 1);
  drawCloud(ctx, 470, 90, 0.75);

  // Far mountains
  ctx.fillStyle = '#8aa7bf';
  ctx.beginPath();
  ctx.moveTo(0, 430);
  ctx.lineTo(210, 250);
  ctx.lineTo(360, 390);
  ctx.lineTo(500, 270);
  ctx.lineTo(690, 430);
  ctx.lineTo(960, 330);
  ctx.lineTo(960, 640);
  ctx.lineTo(0, 640);
  ctx.closePath();
  ctx.fill();

  // Near mountain
  ctx.fillStyle = '#5d8f78';
  ctx.beginPath();
  ctx.moveTo(430, 480);
  ctx.lineTo(700, 265);
  ctx.lineTo(960, 480);
  ctx.lineTo(960, 640);
  ctx.lineTo(380, 640);
  ctx.closePath();
  ctx.fill();

  // Ground
  ctx.fillStyle = '#8ccf6e';
  ctx.fillRect(0, 470, 960, 170);

  // Path
  ctx.fillStyle = '#e3c28a';
  ctx.beginPath();
  ctx.moveTo(410, 640);
  ctx.lineTo(505, 640);
  ctx.lineTo(480, 520);
  ctx.lineTo(455, 520);
  ctx.closePath();
  ctx.fill();

  // Tree
  ctx.fillStyle = '#7a4b2a';
  ctx.fillRect(96, 430, 26, 110);
  ctx.fillStyle = '#2f8f4e';
  ctx.beginPath();
  ctx.arc(109, 405, 68, 0, Math.PI * 2);
  ctx.fill();

  // House
  ctx.fillStyle = '#f6e3b4';
  ctx.fillRect(560, 420, 180, 130);
  ctx.fillStyle = '#c8553d';
  ctx.beginPath();
  ctx.moveTo(545, 425);
  ctx.lineTo(650, 340);
  ctx.lineTo(755, 425);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#7a4b2a';
  ctx.fillRect(630, 480, 40, 70);
  ctx.fillStyle = '#9ed7ff';
  ctx.fillRect(585, 455, 34, 34);
  ctx.fillRect(690, 455, 34, 34);

  // Bush
  ctx.fillStyle = '#3c9a5f';
  ctx.beginPath();
  ctx.arc(800, 520, 40, 0, Math.PI * 2);
  ctx.arc(845, 530, 30, 0, Math.PI * 2);
  ctx.fill();

  return canvas;
}

function drawCloud(ctx, x, y, s) {
  ctx.beginPath();
  ctx.ellipse(x, y, 62 * s, 26 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(x - 45 * s, y + 8 * s, 38 * s, 20 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(x + 48 * s, y + 8 * s, 42 * s, 20 * s, 0, 0, Math.PI * 2);
  ctx.fill();
}

// ---- Demo card (made-up text lines, good for showing text mode) ----
function makeDemoCard() {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#dbe4f0';
  ctx.fillRect(0, 0, 960, 600);

  // Card body
  ctx.fillStyle = '#f8fbff';
  ctx.beginPath();
  ctx.roundRect(30, 30, 900, 540, 28);
  ctx.fill();
  ctx.strokeStyle = '#b9c7da';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Header band
  ctx.fillStyle = '#2f5fa8';
  ctx.beginPath();
  ctx.roundRect(30, 30, 900, 112, [28, 28, 0, 0]);
  ctx.fill();

  // Simple avatar on the right (no text)
  ctx.fillStyle = '#e3edf9';
  ctx.beginPath();
  ctx.arc(790, 330, 96, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#9fb6d4';
  ctx.beginPath();
  ctx.arc(790, 302, 36, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(790, 408, 62, 46, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Text lines
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 46px Arial, sans-serif';
  ctx.fillText('CITY LIBRARY CARD', 70, 104);

  ctx.fillStyle = '#1b2430';
  ctx.font = 'bold 38px Arial, sans-serif';
  ctx.fillText('Name: Alex Example', 70, 220);

  ctx.font = '34px Arial, sans-serif';
  ctx.fillText('Member No: 1234 5678', 70, 300);
  ctx.fillText('Valid until: 12/2029', 70, 370);
  ctx.fillText('Address: 12 Example Street', 70, 440);

  ctx.fillStyle = '#5b6b80';
  ctx.font = '22px Arial, sans-serif';
  ctx.fillText('Sample card - not a real ID', 70, 528);

  return canvas;
}

// ---- Start ----
view.dataset.tool = 'move';
updateObjectModelUI();
renderLayerList();
renderControls();
ensureServiceWorker();
