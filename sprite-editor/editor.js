// Sprite editor UI: tools, canvas view, frames, layers, history, browser storage, import and export.
// Drawing math, the file format and the GIF encoder live in sprite-core.js (window.SpriteCore).
(() => {
  'use strict';
  const S = window.SpriteCore;
  const $ = (id) => document.getElementById(id);
  const T = S.TRANSPARENT;

  // ---------- State ----------
  let doc = S.newDoc(32, 32);
  let spriteId = newId();
  const cur = { frame: 0, layer: 0 };
  const prefs = Object.assign(
    { tool: 'pen', size: 1, mirror: false, filled: false, onion: false, grid: true },
    readJSON(localStorage.getItem('sprite-editor:prefs')) || {},
  );
  let primary = S.hexToPx('#1b1b1f');
  let secondary = T;
  const view = { zoom: 8, panX: 0, panY: 0 };
  const ZOOMS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80];
  let sel = null; // { x, y, w, h, float: { pixels, w, h } | null, before: Uint32Array | null }
  let clipboard = null; // { pixels, w, h }
  let clipboardFresh = false; // copied here since the window last lost focus: paste it over the system clipboard
  const history = { undo: [], redo: [] };
  const DEFAULT_PALETTE = [
    '#1b1b1f',
    '#ffffff',
    '#6b6f80',
    '#b7bccb',
    '#7a2e2a',
    '#d1493f',
    '#f08b3a',
    '#f6c85f',
    '#3f7d3a',
    '#8cc152',
    '#2d5c8a',
    '#5aa9e6',
    '#6c4a8e',
    '#c78bd9',
    '#8a5a3b',
    '#e3b78f',
  ];

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function readJSON(s) {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  }
  const savePrefs = () => localStorage.setItem('sprite-editor:prefs', JSON.stringify(prefs));
  const cell = (layer = cur.layer, frame = cur.frame) => doc.layers[layer].frames[frame];
  const frameCount = () => doc.layers[0].frames.length;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- History ----------
  const MAX_HISTORY = 200;
  function pushEntry(e) {
    history.undo.push(e);
    if (history.undo.length > MAX_HISTORY) history.undo.shift();
    history.redo.length = 0;
    changed();
  }
  function pushCell(layer, frame, before) {
    const after = doc.layers[layer].frames[frame].slice();
    if (before.length === after.length && before.every((v, i) => v === after[i])) return;
    pushEntry({ kind: 'cell', layer, frame, before, after });
  }
  // Structural changes (frames, layers, size) keep whole copies of the sprite.
  function docAction(fn) {
    commitFloat();
    const before = S.cloneDoc(doc);
    const curBefore = { ...cur };
    fn();
    cur.frame = clamp(cur.frame, 0, frameCount() - 1);
    cur.layer = clamp(cur.layer, 0, doc.layers.length - 1);
    pushEntry({ kind: 'doc', before, after: S.cloneDoc(doc), curBefore, curAfter: { ...cur } });
    rebuildAll();
  }
  function undo() {
    if (sel && sel.float) {
      cancelFloat();
      return;
    }
    const e = history.undo.pop();
    if (!e) return;
    history.redo.push(e);
    apply(e, 'before');
  }
  function redo() {
    commitFloat();
    const e = history.redo.pop();
    if (!e) return;
    history.undo.push(e);
    apply(e, 'after');
  }
  function apply(e, side) {
    sel = null;
    if (e.kind === 'cell') {
      if (doc.layers[e.layer] && doc.layers[e.layer].frames[e.frame])
        doc.layers[e.layer].frames[e.frame] = e[side].slice();
      cur.layer = e.layer;
      cur.frame = e.frame;
    } else {
      const sizeChanged = doc.width !== e[side].width || doc.height !== e[side].height;
      doc = S.cloneDoc(e[side]);
      Object.assign(cur, side === 'before' ? e.curBefore : e.curAfter);
      if (sizeChanged) fitView();
    }
    cur.frame = clamp(cur.frame, 0, frameCount() - 1);
    cur.layer = clamp(cur.layer, 0, doc.layers.length - 1);
    rebuildAll();
    changed();
  }

  // ---------- Storage (IndexedDB, one record per sprite) ----------
  let db = null;
  const dbReady = new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open('crane-sprite-editor', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('sprites', { keyPath: 'id' });
    req.onsuccess = () => resolve((db = req.result));
    req.onerror = () => resolve(null);
  });
  const store = (mode) => db.transaction('sprites', mode).objectStore('sprites');
  const idb = (req) =>
    new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });

  let saveTimer = 0;
  let dirty = false;
  function changed() {
    dirty = true;
    setStatus('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    if (!dirty) return;
    dirty = false;
    if (!db) {
      setStatus('Not saved in this browser: use Save file', true);
      return;
    }
    try {
      await idb(
        store('readwrite').put({
          id: spriteId,
          name: doc.name,
          width: doc.width,
          height: doc.height,
          frames: frameCount(),
          updatedAt: Date.now(),
          thumb: thumbURL(),
          data: S.serialize(doc),
        }),
      );
      localStorage.setItem('sprite-editor:last', spriteId);
      setStatus('Saved in this browser ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    } catch (err) {
      dirty = true;
      setStatus('Not saved: ' + (err && err.name === 'QuotaExceededError' ? 'storage full' : 'storage error'), true);
    }
  }
  function setStatus(text, warn = false) {
    const el = $('status');
    el.textContent = text;
    el.classList.toggle('warn', warn);
  }
  function thumbURL() {
    const c = document.createElement('canvas');
    const k = Math.max(1, Math.floor(96 / Math.max(doc.width, doc.height)));
    c.width = doc.width * k;
    c.height = doc.height * k;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(pixelsToCanvas(S.composite(doc, 0), doc.width, doc.height), 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  async function loadLast() {
    await dbReady;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    // A sprite the tab was closed on before IndexedDB finished: written synchronously by flushOnClose.
    const pending = readJSON(localStorage.getItem('sprite-editor:pending'));
    localStorage.removeItem('sprite-editor:pending');
    if (pending && pending.id && pending.data) {
      try {
        openDoc(S.deserialize(pending.data), pending.id, true);
        return;
      } catch {
        /* fall back to the stored copy */
      }
    }
    const id = localStorage.getItem('sprite-editor:last');
    if (db && id) {
      try {
        const rec = await idb(store('readonly').get(id));
        if (rec) {
          openDoc(S.deserialize(rec.data), rec.id, false);
          setStatus('Saved in this browser');
          return;
        }
      } catch {
        /* fall through to a blank sprite */
      }
    }
    openDoc(S.newDoc(32, 32), newId(), false);
    setStatus(db ? 'Saves in this browser as you draw' : 'Browser storage is off: use Save file', !db);
  }

  function openDoc(d, id, save = true) {
    commitFloat();
    if (dirty) saveNow();
    doc = d;
    spriteId = id;
    cur.frame = 0;
    cur.layer = doc.layers.length - 1;
    sel = null;
    history.undo.length = 0;
    history.redo.length = 0;
    $('name').value = doc.name;
    $('fps').value = doc.fps;
    fitView();
    rebuildAll();
    if (save) changed();
  }

  // ---------- Canvas view ----------
  const stage = $('stage');
  const canvas = $('view');
  const ctx = canvas.getContext('2d');
  let dpr = 1;
  let colors = {};
  const scratch = document.createElement('canvas');
  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    for (const k of ['stage', 'check-a', 'check-b', 'grid', 'ink', 'paper'])
      colors[k] = cs.getPropertyValue('--' + k).trim();
  }
  function pixelsToCanvas(px, w, h, target = scratch) {
    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
    target
      .getContext('2d')
      .putImageData(new ImageData(new Uint8ClampedArray(px.buffer, px.byteOffset, w * h * 4), w, h), 0, 0);
    return target;
  }

  function resizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(stage.clientWidth * dpr);
    canvas.height = Math.round(stage.clientHeight * dpr);
    render();
  }
  function fitView() {
    const w = stage.clientWidth || 600;
    const h = stage.clientHeight || 400;
    const fit = Math.min((w - 40) / doc.width, (h - 40) / doc.height);
    view.zoom = ZOOMS.filter((z) => z <= fit).pop() || 1;
    view.panX = Math.round((w - doc.width * view.zoom) / 2);
    view.panY = Math.round((h - doc.height * view.zoom) / 2);
    render();
  }
  function zoomTo(z, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
    z = clamp(z, ZOOMS[0], ZOOMS[ZOOMS.length - 1]);
    const sx = (cx - view.panX) / view.zoom;
    const sy = (cy - view.panY) / view.zoom;
    view.zoom = z;
    view.panX = Math.round(cx - sx * z);
    view.panY = Math.round(cy - sy * z);
    render();
  }
  function zoomStep(dir, cx, cy) {
    const i = ZOOMS.findIndex((z) => z >= view.zoom);
    const at = ZOOMS[i] === view.zoom ? i : dir > 0 ? i - 1 : i;
    zoomTo(ZOOMS[clamp(at + dir, 0, ZOOMS.length - 1)], cx, cy);
  }

  let raf = 0;
  function render() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  }
  let hover = null;
  const onionCanvas = document.createElement('canvas');
  const floatCanvas = document.createElement('canvas');
  function draw() {
    const W = canvas.width / dpr;
    const H = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colors.stage;
    ctx.fillRect(0, 0, W, H);
    const z = view.zoom;
    const x0 = view.panX;
    const y0 = view.panY;
    const sw = doc.width * z;
    const sh = doc.height * z;
    // checkerboard
    const tile = 8;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, sw, sh);
    ctx.clip();
    ctx.fillStyle = colors['check-a'];
    ctx.fillRect(x0, y0, sw, sh);
    ctx.fillStyle = colors['check-b'];
    const cx0 = Math.max(0, Math.floor(-x0 / tile));
    const cy0 = Math.max(0, Math.floor(-y0 / tile));
    const cx1 = Math.min(Math.ceil(sw / tile), Math.ceil((W - x0) / tile));
    const cy1 = Math.min(Math.ceil(sh / tile), Math.ceil((H - y0) / tile));
    for (let ty = cy0; ty < cy1; ty++)
      for (let tx = cx0 + ((cx0 + ty) % 2); tx < cx1; tx += 2) ctx.fillRect(x0 + tx * tile, y0 + ty * tile, tile, tile);
    ctx.imageSmoothingEnabled = false;
    if (prefs.onion && frameCount() > 1) {
      const prev = (cur.frame - 1 + frameCount()) % frameCount();
      const next = (cur.frame + 1) % frameCount();
      if (prev !== cur.frame) {
        ctx.globalAlpha = 0.28;
        ctx.drawImage(pixelsToCanvas(S.composite(doc, prev), doc.width, doc.height, onionCanvas), x0, y0, sw, sh);
      }
      if (next !== prev) {
        ctx.globalAlpha = 0.14;
        ctx.drawImage(pixelsToCanvas(S.composite(doc, next), doc.width, doc.height, onionCanvas), x0, y0, sw, sh);
      }
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(pixelsToCanvas(S.composite(doc, cur.frame), doc.width, doc.height), x0, y0, sw, sh);
    if (sel && sel.float) {
      const f = sel.float;
      ctx.drawImage(pixelsToCanvas(f.pixels, f.w, f.h, floatCanvas), x0 + sel.x * z, y0 + sel.y * z, f.w * z, f.h * z);
    }
    // grid
    if (prefs.grid && z >= 6) {
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1 / dpr;
      ctx.beginPath();
      const gx0 = Math.max(0, Math.floor(-x0 / z));
      const gx1 = Math.min(doc.width, Math.ceil((W - x0) / z));
      const gy0 = Math.max(0, Math.floor(-y0 / z));
      const gy1 = Math.min(doc.height, Math.ceil((H - y0) / z));
      for (let x = gx0; x <= gx1; x++) {
        const px = Math.round((x0 + x * z) * dpr) / dpr + 0.5 / dpr;
        ctx.moveTo(px, y0);
        ctx.lineTo(px, y0 + sh);
      }
      for (let y = gy0; y <= gy1; y++) {
        const py = Math.round((y0 + y * z) * dpr) / dpr + 0.5 / dpr;
        ctx.moveTo(x0, py);
        ctx.lineTo(x0 + sw, py);
      }
      ctx.stroke();
    }
    // brush outline
    if (hover && !pan && ['pen', 'eraser', 'dither'].includes(prefs.tool)) {
      const s = prefs.size;
      const o = Math.floor((s - 1) / 2);
      const outline = (hx) => {
        // Black inside white, so the outline shows on light and dark pixels alike.
        const r = [x0 + (hx - o) * z + 0.5, y0 + (hover.y - o) * z + 0.5, s * z - 1, s * z - 1];
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#ffffff';
        ctx.strokeRect(r[0] - 1, r[1] - 1, r[2] + 2, r[3] + 2);
        ctx.strokeStyle = '#000000';
        ctx.strokeRect(...r);
      };
      outline(hover.x);
      if (prefs.mirror) outline(doc.width - 1 - hover.x - (s - 1) + 2 * o);
    }
    ctx.restore();
    // selection
    if (sel) {
      const rx = x0 + sel.x * z + 0.5;
      const ry = y0 + sel.y * z + 0.5;
      const rw = sel.w * z - 1;
      const rh = sel.h * z - 1;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.strokeStyle = colors.paper;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -antsOffset;
      ctx.strokeStyle = colors.ink;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
    }
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 - 0.5, y0 - 0.5, sw + 1, sh + 1);
    $('zoom-label').textContent = z + '×';
    hud();
  }
  let antsOffset = 0;
  setInterval(() => {
    if (sel) {
      antsOffset = (antsOffset + 1) % 8;
      render();
    }
  }, 120);

  function hud() {
    const parts = [`${doc.width}×${doc.height}`, `frame ${cur.frame + 1}/${frameCount()}`];
    if (hover) parts.unshift(`x ${hover.x}  y ${hover.y}`);
    if (sel) parts.push(`selection ${sel.w}×${sel.h}`);
    if (!doc.layers[cur.layer].visible) parts.push('layer hidden');
    $('hud').textContent = parts.join(' · ');
  }

  // ---------- Drawing ----------
  const inBounds = (x, y) => x >= 0 && y >= 0 && x < doc.width && y < doc.height;
  const inSel = (x, y) => !sel || sel.float || (x >= sel.x && y >= sel.y && x < sel.x + sel.w && y < sel.y + sel.h);
  function setPx(c, x, y, color) {
    if (inBounds(x, y) && inSel(x, y)) c[y * doc.width + x] = color;
  }
  // A brush stamp at (x, y), mirrored across the vertical centre line when Mirror is on.
  function stamp(c, x, y, color, ditherAlt) {
    const s = prefs.size;
    const o = Math.floor((s - 1) / 2);
    const put = (px, py) => {
      if (ditherAlt === undefined) setPx(c, px, py, color);
      else setPx(c, px, py, (px + py) % 2 === 0 ? color : ditherAlt);
    };
    for (let dy = 0; dy < s; dy++)
      for (let dx = 0; dx < s; dx++) {
        const px = x - o + dx;
        const py = y - o + dy;
        put(px, py);
        if (prefs.mirror) put(doc.width - 1 - px, py);
      }
  }

  let stroke = null; // { tool, button, color, alt, start, last, before, layer, frame }
  let pan = null;
  let spaceHeld = false;
  const pointers = new Map();
  let pinch = null;

  function spritePoint(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.floor((e.clientX - r.left - view.panX) / view.zoom),
      y: Math.floor((e.clientY - r.top - view.panY) / view.zoom),
      sx: e.clientX - r.left,
      sy: e.clientY - r.top,
    };
  }
  function constrain(start, p, tool) {
    let dx = p.x - start.x;
    let dy = p.y - start.y;
    if (tool === 'line') {
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      if (ay < ax / 2) dy = 0;
      else if (ax < ay / 2) dx = 0;
      else {
        const m = Math.max(ax, ay);
        dx = Math.sign(dx) * m;
        dy = Math.sign(dy) * m;
      }
    } else {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * m;
      dy = Math.sign(dy || 1) * m;
    }
    return { x: start.x + dx, y: start.y + dy };
  }
  function pickAt(p, button) {
    if (!inBounds(p.x, p.y)) return;
    const px = S.composite(doc, cur.frame)[p.y * doc.width + p.x];
    setColor(button === 2 ? 'secondary' : 'primary', px >>> 24 ? (px | 0xff000000) >>> 0 : T);
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (e.pointerType === 'touch' && pointers.size === 2) {
      cancelStroke();
      startPinch();
      return;
    }
    if (pinch) return;
    const p = spritePoint(e);
    if (e.button === 1 || spaceHeld || prefs.tool === 'pan') {
      pan = { sx: e.clientX, sy: e.clientY, px: view.panX, py: view.panY };
      stage.classList.add('panning');
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    const tool = e.altKey ? 'picker' : prefs.tool;
    const color = e.button === 2 ? secondary : primary;
    const alt = e.button === 2 ? primary : secondary;
    if (tool !== 'select') commitFloat();
    if (tool === 'picker') {
      pickAt(p, e.button);
      stroke = { tool, button: e.button };
      return;
    }
    const layer = cur.layer;
    const frame = cur.frame;
    const before = cell().slice();
    stroke = { tool, button: e.button, color, alt, start: p, last: p, before, layer, frame, shift: e.shiftKey };
    const c = cell();
    if (tool === 'pen' || tool === 'eraser' || tool === 'dither') {
      const col = tool === 'eraser' ? T : color;
      stamp(c, p.x, p.y, col, tool === 'dither' ? alt : undefined);
    } else if (tool === 'bucket') {
      if (inBounds(p.x, p.y) && inSel(p.x, p.y)) {
        if (sel && !sel.float) {
          const copy = c.slice();
          S.floodFill(copy, doc.width, doc.height, p.x, p.y, color, e.shiftKey);
          for (let y = sel.y; y < sel.y + sel.h; y++)
            for (let x = sel.x; x < sel.x + sel.w; x++) c[y * doc.width + x] = copy[y * doc.width + x];
        } else S.floodFill(c, doc.width, doc.height, p.x, p.y, color, e.shiftKey);
      }
      endStroke();
      return;
    } else if (tool === 'select') {
      if (sel && p.x >= sel.x && p.y >= sel.y && p.x < sel.x + sel.w && p.y < sel.y + sel.h) {
        if (!sel.float) liftSelection();
        stroke.before = null;
        stroke.moveSel = { x: sel.x, y: sel.y };
      } else {
        commitFloat();
        sel = null;
        stroke.before = null;
        stroke.newSel = true;
      }
    }
    render();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      movePinch();
      return;
    }
    const p = spritePoint(e);
    const h = inBounds(p.x, p.y) ? { x: p.x, y: p.y } : null;
    if ((h && (!hover || h.x !== hover.x || h.y !== hover.y)) || (!h && hover)) {
      hover = h;
      render();
    }
    if (pan) {
      view.panX = pan.px + (e.clientX - pan.sx);
      view.panY = pan.py + (e.clientY - pan.sy);
      render();
      return;
    }
    if (!stroke) return;
    const s = stroke;
    if (s.tool === 'picker') {
      pickAt(p, s.button);
      return;
    }
    const c = cell(s.layer, s.frame);
    if (s.tool === 'pen' || s.tool === 'eraser' || s.tool === 'dither') {
      const col = s.tool === 'eraser' ? T : s.color;
      for (const [x, y] of S.linePoints(s.last.x, s.last.y, p.x, p.y))
        stamp(c, x, y, col, s.tool === 'dither' ? s.alt : undefined);
      s.last = p;
    } else if (s.tool === 'line' || s.tool === 'rect' || s.tool === 'ellipse') {
      c.set(s.before);
      const end = e.shiftKey ? constrain(s.start, p, s.tool) : p;
      const pts =
        s.tool === 'line'
          ? S.linePoints(s.start.x, s.start.y, end.x, end.y)
          : s.tool === 'rect'
            ? S.rectPoints(s.start.x, s.start.y, end.x, end.y, prefs.filled)
            : S.ellipsePoints(s.start.x, s.start.y, end.x, end.y, prefs.filled);
      if (s.tool === 'line' || !prefs.filled) for (const [x, y] of pts) stamp(c, x, y, s.color);
      else for (const [x, y] of pts) setPx(c, x, y, s.color);
      s.last = end;
    } else if (s.tool === 'move') {
      c.set(S.shift(s.before, doc.width, doc.height, p.x - s.start.x, p.y - s.start.y, e.shiftKey));
    } else if (s.tool === 'select') {
      if (s.moveSel) {
        sel.x = s.moveSel.x + p.x - s.start.x;
        sel.y = s.moveSel.y + p.y - s.start.y;
      } else {
        const x0 = clamp(Math.min(s.start.x, p.x), 0, doc.width - 1);
        const y0 = clamp(Math.min(s.start.y, p.y), 0, doc.height - 1);
        const x1 = clamp(Math.max(s.start.x, p.x), 0, doc.width - 1);
        const y1 = clamp(Math.max(s.start.y, p.y), 0, doc.height - 1);
        sel = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, float: null, before: null };
      }
    }
    render();
  });

  const pointerEnd = (e) => {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      return;
    }
    if (pan) {
      pan = null;
      stage.classList.remove('panning');
      return;
    }
    if (stroke) endStroke();
  };
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('pointercancel', (e) => {
    cancelStroke();
    pointerEnd(e);
  });
  canvas.addEventListener('pointerleave', () => {
    if (hover) {
      hover = null;
      render();
    }
  });

  function endStroke() {
    const s = stroke;
    stroke = null;
    if (!s || s.tool === 'picker') return;
    if (s.tool === 'select') {
      if (s.newSel && sel && sel.w === 1 && sel.h === 1) sel = null;
      render();
      return;
    }
    pushCell(s.layer, s.frame, s.before);
    afterDraw();
  }
  function cancelStroke() {
    if (stroke && stroke.before) cell(stroke.layer, stroke.frame).set(stroke.before);
    stroke = null;
    render();
  }
  function afterDraw() {
    updateThumb(cur.frame);
    renderUsed();
    render();
  }

  function startPinch() {
    const [a, b] = [...pointers.values()];
    pinch = {
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      zoom: view.zoom,
      panX: view.panX,
      panY: view.panY,
    };
  }
  function movePinch() {
    if (pointers.size < 2) return;
    const [a, b] = [...pointers.values()];
    const r = canvas.getBoundingClientRect();
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const want = pinch.zoom * (dist / pinch.dist);
    const z = ZOOMS.reduce((best, v) => (Math.abs(v - want) < Math.abs(best - want) ? v : best), ZOOMS[0]);
    const sx = (pinch.mx - r.left - pinch.panX) / pinch.zoom;
    const sy = (pinch.my - r.top - pinch.panY) / pinch.zoom;
    view.zoom = z;
    view.panX = Math.round(mx - r.left - sx * z);
    view.panY = Math.round(my - r.top - sy * z);
    render();
  }

  let wheelAcc = 0;
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      wheelAcc += e.deltaY * (e.ctrlKey ? 6 : 1) * (e.deltaMode === 1 ? 30 : 1);
      while (Math.abs(wheelAcc) >= 60) {
        const dir = wheelAcc > 0 ? -1 : 1;
        wheelAcc -= -dir * 60;
        zoomStep(dir, e.clientX - r.left, e.clientY - r.top);
      }
    },
    { passive: false },
  );

  // ---------- Selection ----------
  function cropCell(c, x, y, w, h) {
    const out = new Uint32Array(w * h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const sx = x + i;
        const sy = y + j;
        if (inBounds(sx, sy)) out[j * w + i] = c[sy * doc.width + sx];
      }
    return out;
  }
  function liftSelection() {
    const c = cell();
    sel.before = c.slice();
    sel.float = { pixels: cropCell(c, sel.x, sel.y, sel.w, sel.h), w: sel.w, h: sel.h };
    for (let y = sel.y; y < sel.y + sel.h; y++)
      for (let x = sel.x; x < sel.x + sel.w; x++) if (inBounds(x, y)) c[y * doc.width + x] = T;
  }
  function commitFloat() {
    if (!sel || !sel.float) return;
    const c = cell();
    const f = sel.float;
    for (let j = 0; j < f.h; j++)
      for (let i = 0; i < f.w; i++) {
        const px = f.pixels[j * f.w + i];
        const x = sel.x + i;
        const y = sel.y + j;
        if (px >>> 24 && inBounds(x, y)) c[y * doc.width + x] = px;
      }
    const before = sel.before;
    sel.float = null;
    sel.before = null;
    if (before) pushCell(cur.layer, cur.frame, before);
    afterDraw();
  }
  function cancelFloat() {
    if (!sel) return;
    if (sel.float && sel.before) cell().set(sel.before);
    sel = null;
    afterDraw();
  }
  function copySel(cut) {
    if (!sel) return false;
    clipboard = sel.float
      ? { pixels: sel.float.pixels.slice(), w: sel.float.w, h: sel.float.h }
      : { pixels: cropCell(cell(), sel.x, sel.y, sel.w, sel.h), w: sel.w, h: sel.h };
    clipboardFresh = true;
    if (cut) deleteSel();
    if (navigator.clipboard && window.ClipboardItem) {
      const c = document.createElement('canvas');
      pixelsToCanvas(clipboard.pixels, clipboard.w, clipboard.h, c);
      c.toBlob((blob) => {
        if (blob) navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
      }, 'image/png');
    }
    return true;
  }
  function deleteSel() {
    if (!sel) return;
    if (sel.float) {
      const before = sel.before;
      sel = null;
      if (before) pushCell(cur.layer, cur.frame, before);
    } else {
      const before = cell().slice();
      for (let y = sel.y; y < sel.y + sel.h; y++)
        for (let x = sel.x; x < sel.x + sel.w; x++) if (inBounds(x, y)) cell()[y * doc.width + x] = T;
      pushCell(cur.layer, cur.frame, before);
    }
    afterDraw();
  }
  function pasteBlock(block) {
    commitFloat();
    if (block.w > doc.width || block.h > doc.height) {
      // Paste larger than the canvas: crop to what fits.
      const w = Math.min(block.w, doc.width);
      const h = Math.min(block.h, doc.height);
      const out = new Uint32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = block.pixels[y * block.w + x];
      block = { pixels: out, w, h };
      setStatus('Pasted image cropped to the canvas');
    }
    const at = sel ? { x: sel.x, y: sel.y } : { x: 0, y: 0 };
    sel = {
      x: clamp(at.x, 0, doc.width - block.w),
      y: clamp(at.y, 0, doc.height - block.h),
      w: block.w,
      h: block.h,
      float: { pixels: block.pixels.slice(), w: block.w, h: block.h },
      before: cell().slice(),
    };
    setTool('select', true);
    render();
  }

  // ---------- Colours and palette ----------
  function setColor(which, px) {
    if (which === 'primary') primary = px;
    else secondary = px;
    paintSwatches();
  }
  function paintSwatches() {
    for (const [which, px] of [
      ['primary', primary],
      ['secondary', secondary],
    ]) {
      const sw = $('sw-' + which);
      sw.style.setProperty('--c', px >>> 24 ? S.pxToHex(px) : 'transparent');
      $('c-' + which).value = px >>> 24 ? S.pxToHex(px) : '#ffffff';
      sw.title =
        (which === 'primary' ? 'Left click colour: ' : 'Right click colour: ') + (px >>> 24 ? S.pxToHex(px) : 'clear');
    }
    for (const el of document.querySelectorAll('.swatches .swatch'))
      el.classList.toggle('on', Number(el.dataset.px) === primary);
  }
  $('c-primary').addEventListener('input', (e) => setColor('primary', S.hexToPx(e.target.value)));
  $('c-secondary').addEventListener('input', (e) => setColor('secondary', S.hexToPx(e.target.value)));

  function swatchButton(px, title, onRemove) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.px = String(px);
    b.style.setProperty('--c', px >>> 24 ? S.pxToHex(px) : 'transparent');
    b.title = title;
    b.addEventListener('click', (e) => {
      if (e.shiftKey && onRemove) onRemove();
      else setColor('primary', px);
    });
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      setColor('secondary', px);
    });
    return b;
  }
  function renderPalette() {
    const box = $('palette');
    box.textContent = '';
    box.append(swatchButton(T, 'Clear (transparent)'));
    const list = doc.palette.length ? doc.palette : DEFAULT_PALETTE;
    list.forEach((hex, i) =>
      box.append(
        swatchButton(S.hexToPx(hex), `${hex} · right click for the second colour · shift click to remove`, () => {
          if (!doc.palette.length) doc.palette = DEFAULT_PALETTE.slice();
          doc.palette.splice(i, 1);
          if (!doc.palette.length) doc.palette = [S.pxToHex(primary)];
          renderPalette();
          changed();
        }),
      ),
    );
    paintSwatches();
  }
  function renderUsed() {
    const box = $('used');
    box.textContent = '';
    for (const px of S.colorsInUse(doc, 32)) box.append(swatchButton(px, S.pxToHex(px)));
    paintSwatches();
  }

  // ---------- Frames strip ----------
  let dragFrom = -1;
  function rebuildStrip() {
    const strip = $('strip');
    strip.textContent = '';
    for (let f = 0; f < frameCount(); f++) {
      const li = document.createElement('li');
      li.className = f === cur.frame ? 'on' : '';
      li.draggable = true;
      li.title = `Frame ${f + 1}`;
      const c = document.createElement('canvas');
      li.append(c);
      const n = document.createElement('span');
      n.className = 'num';
      n.textContent = f + 1;
      li.append(n);
      li.addEventListener('click', () => selectFrame(f));
      li.addEventListener('dragstart', (e) => {
        dragFrom = f;
        e.dataTransfer.effectAllowed = 'move';
      });
      li.addEventListener('dragover', (e) => {
        e.preventDefault();
        li.classList.add('drop');
      });
      li.addEventListener('dragleave', () => li.classList.remove('drop'));
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        li.classList.remove('drop');
        if (dragFrom >= 0 && dragFrom !== f) moveFrame(dragFrom, f);
        dragFrom = -1;
      });
      strip.append(li);
      updateThumb(f);
    }
    strip.children[cur.frame]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function updateThumb(f) {
    const li = $('strip').children[f];
    if (!li) return;
    const c = li.querySelector('canvas');
    const k = Math.max(1, Math.floor(64 / Math.max(doc.width, doc.height)));
    c.width = doc.width * k;
    c.height = doc.height * k;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(pixelsToCanvas(S.composite(doc, f), doc.width, doc.height), 0, 0, c.width, c.height);
  }
  function selectFrame(f) {
    commitFloat();
    cur.frame = clamp(f, 0, frameCount() - 1);
    for (const [i, li] of [...$('strip').children].entries()) li.classList.toggle('on', i === cur.frame);
    $('strip').children[cur.frame]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    render();
  }
  function moveFrame(from, to) {
    docAction(() => {
      for (const l of doc.layers) l.frames.splice(to, 0, l.frames.splice(from, 1)[0]);
      cur.frame = to;
    });
  }

  // ---------- Layers ----------
  function rebuildLayers() {
    const ol = $('layers');
    ol.textContent = '';
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      const l = doc.layers[i];
      const li = document.createElement('li');
      li.className = i === cur.layer ? 'on' : '';
      const eye = document.createElement('input');
      eye.type = 'checkbox';
      eye.className = 'eye';
      eye.checked = l.visible;
      eye.title = 'Show layer';
      eye.addEventListener('click', (e) => e.stopPropagation());
      eye.addEventListener('change', () => {
        l.visible = eye.checked;
        rebuildStrip();
        render();
        changed();
      });
      const name = document.createElement('input');
      name.className = 'lname';
      name.value = l.name;
      name.spellcheck = false;
      name.addEventListener('change', () => {
        l.name = name.value.trim() || l.name;
        changed();
      });
      li.append(eye, name);
      li.addEventListener('click', () => {
        if (cur.layer === i) return;
        commitFloat();
        cur.layer = i;
        rebuildLayers();
        render();
      });
      ol.append(li);
    }
    $('opacity').value = Math.round((doc.layers[cur.layer].opacity ?? 1) * 100);
  }
  $('opacity').addEventListener('input', (e) => {
    doc.layers[cur.layer].opacity = e.target.value / 100;
    render();
  });
  $('opacity').addEventListener('change', () => {
    rebuildStrip();
    changed();
  });

  function rebuildAll() {
    rebuildStrip();
    rebuildLayers();
    renderPalette();
    renderUsed();
    $('fps-out').textContent = doc.fps + ' fps';
    render();
  }

  // ---------- Preview ----------
  const preview = $('preview');
  let previewFrame = 0;
  let previewLast = 0;
  function previewTick(t) {
    const interval = 1000 / doc.fps;
    if (t - previewLast >= interval) {
      previewLast = t;
      previewFrame = (previewFrame + 1) % frameCount();
      const k = Math.max(1, Math.floor(160 / Math.max(doc.width, doc.height)));
      const w = doc.width * k;
      const h = doc.height * k;
      if (preview.width !== w || preview.height !== h) {
        preview.width = w;
        preview.height = h;
      }
      const g = preview.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.clearRect(0, 0, w, h);
      g.drawImage(pixelsToCanvas(S.composite(doc, previewFrame % frameCount()), doc.width, doc.height), 0, 0, w, h);
    }
    requestAnimationFrame(previewTick);
  }
  $('fps').addEventListener('input', (e) => {
    doc.fps = Number(e.target.value);
    $('fps-out').textContent = doc.fps + ' fps';
  });
  $('fps').addEventListener('change', changed);

  // ---------- Tools ----------
  const ICONS = {
    pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    eraser: '<path d="M9 20h11"/><path d="M4 15l9-9 6 6-7 7H8z"/><path d="M9 10l6 6"/>',
    bucket:
      '<path d="M4 12l7-7 7 7-7 7z"/><path d="M4 12h14"/><path d="M20 15c-1 2-1.5 3-1.5 4a1.5 1.5 0 0 0 3 0c0-1-.5-2-1.5-4z"/>',
    line: '<path d="M5 19L19 5"/><rect x="3" y="17" width="4" height="4"/><rect x="17" y="3" width="4" height="4"/>',
    rect: '<rect x="4" y="6" width="16" height="12"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
    picker: '<path d="M15 4l5 5"/><path d="M17.5 6.5L7 17l-3 1 1-3L15.5 4.5"/><path d="M13 7l4 4"/>',
    move: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
    select: '<rect x="4" y="5" width="16" height="14" stroke-dasharray="3 2.5"/>',
    dither:
      '<g fill="currentColor" stroke="none"><rect x="4" y="4" width="4" height="4"/><rect x="12" y="4" width="4" height="4"/><rect x="8" y="8" width="4" height="4"/><rect x="16" y="8" width="4" height="4"/><rect x="4" y="12" width="4" height="4"/><rect x="12" y="12" width="4" height="4"/><rect x="8" y="16" width="4" height="4"/><rect x="16" y="16" width="4" height="4"/></g>',
  };
  const TOOLS = [
    ['pen', 'Pen', 'P'],
    ['eraser', 'Eraser', 'E'],
    ['bucket', 'Fill (shift: every pixel of that colour)', 'B'],
    ['picker', 'Pick colour', 'I'],
    ['line', 'Line', 'L'],
    ['rect', 'Rectangle', 'R'],
    ['ellipse', 'Ellipse', 'C'],
    ['dither', 'Dither (checker of both colours)', 'D'],
    ['select', 'Select (drag inside to move)', 'S'],
    ['move', 'Move layer (shift: wrap round)', 'M'],
  ];
  for (const [id, name, key] of TOOLS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.tool = id;
    b.title = `${name} (${key})`;
    b.setAttribute('aria-label', name);
    b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${ICONS[id]}</svg>`;
    b.addEventListener('click', () => setTool(id));
    $('toolset').append(b);
  }
  function setTool(id, keepFloat = false) {
    if (!keepFloat && id !== 'select') commitFloat();
    prefs.tool = id;
    for (const b of $('toolset').children) b.setAttribute('aria-checked', String(b.dataset.tool === id));
    savePrefs();
    render();
  }
  for (let s = 1; s <= 4; s++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.textContent = s;
    b.title = `${s} px brush`;
    b.addEventListener('click', () => setSize(s));
    $('sizes').append(b);
  }
  function setSize(s) {
    prefs.size = clamp(s, 1, 4);
    [...$('sizes').children].forEach((b, i) => b.setAttribute('aria-checked', String(i + 1 === prefs.size)));
    savePrefs();
    render();
  }
  const bindCheck = (id, key, after) => {
    const el = $(id);
    el.checked = !!prefs[key];
    el.addEventListener('change', () => {
      prefs[key] = el.checked;
      savePrefs();
      if (after) after();
      render();
    });
  };
  bindCheck('opt-mirror', 'mirror');
  bindCheck('opt-filled', 'filled');
  bindCheck('opt-onion', 'onion');
  bindCheck('opt-grid', 'grid');
  const toggle = (id) => {
    $(id).click();
  };

  // ---------- Commands ----------
  function scopeCells() {
    const frames = $('scope-frames').checked ? [...Array(frameCount()).keys()] : [cur.frame];
    const layers = $('scope-layers').checked ? [...Array(doc.layers.length).keys()] : [cur.layer];
    return { frames, layers };
  }
  function transform(fn) {
    const { frames, layers } = scopeCells();
    docAction(() => {
      for (const l of layers) for (const f of frames) doc.layers[l].frames[f] = fn(doc.layers[l].frames[f]);
    });
  }
  function rotateAll(ccw) {
    const square = doc.width === doc.height;
    const { frames, layers } = scopeCells();
    const everything = frames.length === frameCount() && layers.length === doc.layers.length;
    if (!square && !everything) {
      setStatus('Turning a non-square sprite needs All frames and All layers ticked', true);
      return;
    }
    docAction(() => {
      const w = doc.width;
      const h = doc.height;
      for (const l of layers)
        for (const f of frames) doc.layers[l].frames[f] = S.rotate(doc.layers[l].frames[f], w, h, ccw);
      if (!square) {
        doc.width = h;
        doc.height = w;
      }
    });
    if (!square) fitView();
  }

  const commands = {
    new: () => openNewDialog(),
    open: () => openGallery(),
    'open-file': () => $('file-open').click(),
    save: () => saveFile(),
    import: () => $('file-image').click(),
    resize: () => openResize(),
    export: () => openExport(),
    swap: () => {
      [primary, secondary] = [secondary, primary];
      paintSwatches();
    },
    'zoom-in': () => zoomStep(1),
    'zoom-out': () => zoomStep(-1),
    fit: () => fitView(),
    'palette-add': () => {
      if (!(primary >>> 24)) return;
      if (!doc.palette.length) doc.palette = DEFAULT_PALETTE.slice();
      const hex = S.pxToHex(primary);
      if (!doc.palette.includes(hex)) doc.palette.push(hex);
      renderPalette();
      changed();
    },
    'frame-add': () =>
      docAction(() => {
        for (const l of doc.layers) l.frames.splice(cur.frame + 1, 0, new Uint32Array(doc.width * doc.height));
        cur.frame++;
      }),
    'frame-dup': () =>
      docAction(() => {
        for (const l of doc.layers) l.frames.splice(cur.frame + 1, 0, l.frames[cur.frame].slice());
        cur.frame++;
      }),
    'frame-del': () => {
      if (frameCount() === 1) return docAction(() => doc.layers.forEach((l) => l.frames[0].fill(T)));
      docAction(() => {
        for (const l of doc.layers) l.frames.splice(cur.frame, 1);
      });
    },
    'frame-left': () => cur.frame > 0 && moveFrame(cur.frame, cur.frame - 1),
    'frame-right': () => cur.frame < frameCount() - 1 && moveFrame(cur.frame, cur.frame + 1),
    'layer-add': () =>
      docAction(() => {
        doc.layers.splice(cur.layer + 1, 0, {
          name: `Layer ${doc.layers.length + 1}`,
          visible: true,
          opacity: 1,
          frames: Array.from({ length: frameCount() }, () => new Uint32Array(doc.width * doc.height)),
        });
        cur.layer++;
      }),
    'layer-dup': () =>
      docAction(() => {
        const l = doc.layers[cur.layer];
        doc.layers.splice(cur.layer + 1, 0, { ...l, name: l.name + ' copy', frames: l.frames.map((c) => c.slice()) });
        cur.layer++;
      }),
    'layer-del': () => {
      if (doc.layers.length === 1) return;
      docAction(() => doc.layers.splice(cur.layer, 1));
    },
    'layer-up': () => {
      if (cur.layer >= doc.layers.length - 1) return;
      docAction(() => {
        const [l] = doc.layers.splice(cur.layer, 1);
        doc.layers.splice(++cur.layer, 0, l);
      });
    },
    'layer-down': () => {
      if (cur.layer === 0) return;
      docAction(() => {
        const [l] = doc.layers.splice(cur.layer, 1);
        doc.layers.splice(--cur.layer, 0, l);
      });
    },
    'layer-merge': () => {
      if (cur.layer === 0) return;
      docAction(() => {
        const top = doc.layers[cur.layer];
        const below = doc.layers[cur.layer - 1];
        below.frames = below.frames.map((c, f) => {
          const out = c.slice();
          const t = top.frames[f];
          if (top.visible)
            for (let i = 0; i < out.length; i++) if (t[i] >>> 24) out[i] = S.blend(out[i], t[i], top.opacity);
          return out;
        });
        doc.layers.splice(cur.layer, 1);
        cur.layer--;
      });
    },
    'flip-h': () => transform((c) => S.flip(c, doc.width, doc.height, true)),
    'flip-v': () => transform((c) => S.flip(c, doc.width, doc.height, false)),
    'rot-cw': () => rotateAll(false),
    'rot-ccw': () => rotateAll(true),
    clear: () => transform(() => new Uint32Array(doc.width * doc.height)),
    'ex-png': () => exportPNG(false),
    'ex-sheet': () => exportPNG(true),
    'ex-gif': () => exportGIF(),
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmd]');
    if (b && commands[b.dataset.cmd]) commands[b.dataset.cmd]();
  });

  $('name').addEventListener('change', (e) => {
    doc.name = e.target.value.trim() || 'sprite';
    e.target.value = doc.name;
    changed();
  });

  // ---------- Files ----------
  const fileBase = () => (doc.name || 'sprite').replace(/[^\w\- ]+/g, '').trim() || 'sprite';
  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function saveFile() {
    commitFloat();
    download(new Blob([JSON.stringify(S.serialize(doc))], { type: 'application/json' }), fileBase() + '.sprite.json');
  }
  $('file-open').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const d = S.deserialize(JSON.parse(await file.text()));
      $('dlg-open').close();
      openDoc(d, newId());
      setStatus(`Opened ${file.name}`);
    } catch (err) {
      setStatus(err.message || 'That file could not be read', true);
    }
  });

  // Images: a PNG (or any image) sliced into frames.
  let importPixels = null;
  $('file-image').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) openImport(await imageToPixels(file));
  });
  async function imageToPixels(blob) {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height);
    return { pixels: new Uint32Array(data.data.buffer.slice(0)), w: c.width, h: c.height };
  }
  function openImport(img) {
    if (img.w > 4096 || img.h > 4096) {
      setStatus('That image is too big for a sprite (max 4096 px)', true);
      return;
    }
    importPixels = img;
    $('im-info').textContent = `Image ${img.w}×${img.h} px.`;
    let fw = img.w;
    let fh = img.h;
    if (img.w > img.h && img.w % img.h === 0) fw = img.h;
    else if (img.h > img.w && img.h % img.w === 0) fh = img.w;
    $('im-w').value = Math.min(fw, 1024);
    $('im-h').value = Math.min(fh, 1024);
    updateImportCount();
    show('dlg-import');
  }
  function updateImportCount() {
    const fw = Number($('im-w').value) || 1;
    const fh = Number($('im-h').value) || 1;
    const n = Math.floor(importPixels.w / fw) * Math.floor(importPixels.h / fh);
    $('im-count').textContent = n
      ? `${n} frame${n === 1 ? '' : 's'}, left to right, top to bottom; empty ones are skipped.`
      : 'The frame is bigger than the image.';
  }
  $('im-w').addEventListener('input', updateImportCount);
  $('im-h').addEventListener('input', updateImportCount);
  $('dlg-import').addEventListener('close', () => {
    if ($('dlg-import').returnValue !== 'ok' || !importPixels) return;
    const img = importPixels;
    const fw = clamp(Number($('im-w').value) || 1, 1, 1024);
    const fh = clamp(Number($('im-h').value) || 1, 1, 1024);
    const cells = [];
    for (let y = 0; y + fh <= img.h; y += fh)
      for (let x = 0; x + fw <= img.w; x += fw) {
        const out = new Uint32Array(fw * fh);
        for (let j = 0; j < fh; j++)
          out.set(img.pixels.subarray((y + j) * img.w + x, (y + j) * img.w + x + fw), j * fw);
        if (out.some((p) => p >>> 24)) cells.push(out);
      }
    if (!cells.length) return setStatus('Nothing to import: the image is empty', true);
    const mode = document.querySelector('input[name="im-mode"]:checked').value;
    if (mode === 'new') {
      const d = S.newDoc(fw, fh);
      d.layers[0].frames = cells;
      d.name = 'imported';
      openDoc(d, newId());
    } else {
      docAction(() => {
        const fitted = cells.map((c) =>
          fw === doc.width && fh === doc.height ? c : S.resizeCanvas(c, fw, fh, doc.width, doc.height),
        );
        doc.layers.forEach((l, i) => {
          const add = i === cur.layer ? fitted : fitted.map(() => new Uint32Array(doc.width * doc.height));
          l.frames.splice(cur.frame + 1, 0, ...add);
        });
        cur.frame++;
      });
    }
    setStatus(`Imported ${cells.length} frame${cells.length === 1 ? '' : 's'}`);
  });

  // ---------- Dialogs ----------
  function show(id) {
    const d = $(id);
    d.returnValue = '';
    if (!d.open) d.showModal();
  }
  function openNewDialog() {
    const box = $('new-presets');
    if (!box.children.length)
      for (const s of [16, 24, 32, 48, 64, 128]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'small';
        b.textContent = `${s}×${s}`;
        b.addEventListener('click', () => {
          $('new-w').value = s;
          $('new-h').value = s;
        });
        box.append(b);
      }
    show('dlg-new');
  }
  $('dlg-new').addEventListener('close', () => {
    if ($('dlg-new').returnValue !== 'ok') return;
    const w = clamp(Math.round(Number($('new-w').value)) || 32, 1, 1024);
    const h = clamp(Math.round(Number($('new-h').value)) || 32, 1, 1024);
    const d = S.newDoc(w, h);
    d.palette = doc.palette.slice(); // keep working with the same colours
    openDoc(d, newId());
  });

  async function openGallery() {
    commitFloat();
    await saveNow();
    const ul = $('gallery');
    ul.textContent = '';
    let recs = [];
    if (db) {
      try {
        recs = await idb(store('readonly').getAll());
      } catch {
        recs = [];
      }
    }
    recs.sort((a, b) => b.updatedAt - a.updatedAt);
    if (!recs.length) {
      const li = document.createElement('li');
      li.textContent = db ? 'No sprites yet.' : 'Browser storage is off here.';
      ul.append(li);
    }
    for (const r of recs) {
      const li = document.createElement('li');
      if (r.id === spriteId) li.className = 'on';
      const img = document.createElement('img');
      img.src = r.thumb;
      img.alt = '';
      const meta = document.createElement('div');
      meta.className = 'meta';
      const b = document.createElement('b');
      b.textContent = r.name;
      const s = document.createElement('span');
      s.textContent = `${r.width}×${r.height} · ${r.frames} frame${r.frames === 1 ? '' : 's'} · ${new Date(r.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
      meta.append(b, s);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'small';
      open.textContent = r.id === spriteId ? 'Open now' : 'Open';
      open.disabled = r.id === spriteId;
      open.addEventListener('click', () => {
        $('dlg-open').close();
        openDoc(S.deserialize(r.data), r.id, false);
        localStorage.setItem('sprite-editor:last', r.id);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'small';
      del.textContent = 'Delete';
      del.addEventListener('click', async () => {
        if (del.dataset.armed !== '1') {
          del.dataset.armed = '1';
          del.textContent = 'Delete for good?';
          return;
        }
        await idb(store('readwrite').delete(r.id));
        if (r.id === spriteId) {
          dirty = false;
          openDoc(S.newDoc(32, 32), newId(), false);
        }
        openGallery();
      });
      li.append(img, meta, open, del);
      ul.append(li);
    }
    show('dlg-open');
  }

  let anchor = [0.5, 0.5];
  function openResize() {
    $('rs-w').value = doc.width;
    $('rs-h').value = doc.height;
    const box = $('rs-anchor');
    box.textContent = '';
    for (const ay of [0, 0.5, 1])
      for (const ax of [0, 0.5, 1]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', `${['top', 'middle', 'bottom'][ay * 2]} ${['left', 'centre', 'right'][ax * 2]}`);
        b.setAttribute('aria-checked', String(ax === anchor[0] && ay === anchor[1]));
        b.textContent = ax === anchor[0] && ay === anchor[1] ? '■' : '·';
        b.addEventListener('click', () => {
          anchor = [ax, ay];
          openResize.refresh();
        });
        box.append(b);
      }
    if (!$('dlg-resize').open) show('dlg-resize');
  }
  openResize.refresh = () => {
    const w = $('rs-w').value;
    const h = $('rs-h').value;
    openResize();
    $('rs-w').value = w;
    $('rs-h').value = h;
  };
  $('dlg-resize').addEventListener('close', () => {
    if ($('dlg-resize').returnValue !== 'ok') return;
    const nw = clamp(Math.round(Number($('rs-w').value)) || doc.width, 1, 1024);
    const nh = clamp(Math.round(Number($('rs-h').value)) || doc.height, 1, 1024);
    if (nw === doc.width && nh === doc.height) return;
    const stretch = $('rs-scale').checked;
    sel = null;
    docAction(() => {
      for (const l of doc.layers)
        l.frames = l.frames.map((c) =>
          stretch
            ? S.scaleCell(c, doc.width, doc.height, nw, nh)
            : S.resizeCanvas(c, doc.width, doc.height, nw, nh, anchor[0], anchor[1]),
        );
      doc.width = nw;
      doc.height = nh;
    });
    fitView();
  });

  function openExport() {
    commitFloat();
    const sel2 = $('ex-scale');
    sel2.textContent = '';
    const best = [1, 2, 4, 8, 10, 16, 20, 32].filter((s) => Math.max(doc.width, doc.height) * s <= 2048);
    const pick = best.find((s) => Math.max(doc.width, doc.height) * s >= 256) || best[best.length - 1] || 1;
    for (const s of best.length ? best : [1]) {
      const o = document.createElement('option');
      o.value = s;
      o.textContent = `${s}× (${doc.width * s}×${doc.height * s})`;
      o.selected = s === pick;
      sel2.append(o);
    }
    $('ex-cols').value = Math.min(frameCount(), Number($('ex-cols').dataset.last) || frameCount());
    updateExportNote();
    show('dlg-export');
  }
  function updateExportNote() {
    const s = Number($('ex-scale').value) || 1;
    const cols = clamp(Number($('ex-cols').value) || 1, 1, frameCount());
    const rows = Math.ceil(frameCount() / cols);
    $('ex-size').textContent =
      `Sprite sheet: ${cols}×${rows} frames, ${doc.width * s * cols}×${doc.height * s * rows} px.`;
  }
  $('ex-scale').addEventListener('change', updateExportNote);
  $('ex-cols').addEventListener('input', () => {
    $('ex-cols').dataset.last = $('ex-cols').value;
    updateExportNote();
  });
  function exportPNG(sheet) {
    const s = Number($('ex-scale').value) || 1;
    const frames = sheet ? [...Array(frameCount()).keys()] : [cur.frame];
    const cols = sheet ? clamp(Number($('ex-cols').value) || 1, 1, frameCount()) : 1;
    const rows = Math.ceil(frames.length / cols);
    const c = document.createElement('canvas');
    c.width = doc.width * s * cols;
    c.height = doc.height * s * rows;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    frames.forEach((f, i) => {
      const src = pixelsToCanvas(S.composite(doc, f), doc.width, doc.height);
      g.drawImage(
        src,
        (i % cols) * doc.width * s,
        Math.floor(i / cols) * doc.height * s,
        doc.width * s,
        doc.height * s,
      );
    });
    c.toBlob(
      (blob) => download(blob, `${fileBase()}${sheet ? '-sheet' : frameCount() > 1 ? `-${cur.frame + 1}` : ''}.png`),
      'image/png',
    );
  }
  function exportGIF() {
    const s = Number($('ex-scale').value) || 1;
    const frames = [...Array(frameCount()).keys()].map((f) => S.composite(doc, f));
    const bytes = S.encodeGif(frames, doc.width, doc.height, { fps: doc.fps, scale: s });
    download(new Blob([bytes], { type: 'image/gif' }), fileBase() + '.gif');
  }

  // ---------- Keyboard and clipboard ----------
  const typing = (e) =>
    e.target.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), select, textarea');
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (mod && k === 's') {
      e.preventDefault();
      saveFile();
      return;
    }
    if (typing(e)) return;
    if (mod) {
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === 'y') {
        e.preventDefault();
        redo();
      } else if (k === 'a') {
        e.preventDefault();
        commitFloat();
        sel = { x: 0, y: 0, w: doc.width, h: doc.height, float: null, before: null };
        setTool('select');
      } else if (k === 'c') {
        if (copySel(false)) e.preventDefault();
      } else if (k === 'x') {
        if (copySel(true)) e.preventDefault();
      } else if (k === 'd') {
        e.preventDefault();
        commitFloat();
        sel = null;
        render();
      }
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      if (!spaceHeld) {
        spaceHeld = true;
        stage.classList.add('panning');
      }
      return;
    }
    const toolKeys = {
      p: 'pen',
      b: 'bucket',
      e: 'eraser',
      l: 'line',
      r: 'rect',
      c: 'ellipse',
      i: 'picker',
      o: 'picker',
      m: 'move',
      s: 'select',
      d: 'dither',
    };
    if (toolKeys[k]) return setTool(toolKeys[k]);
    if (k === 'x') return commands.swap();
    if (k === '[') return setSize(prefs.size - 1);
    if (k === ']') return setSize(prefs.size + 1);
    if (k === 'g') return toggle('opt-grid');
    if (k === 'k') return toggle('opt-onion');
    if (k === 'n') return commands['frame-add']();
    if (k === '0') return fitView();
    if (k === '=' || k === '+') return zoomStep(1);
    if (k === '-') return zoomStep(-1);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      return selectFrame((cur.frame - 1 + frameCount()) % frameCount());
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      return selectFrame((cur.frame + 1) % frameCount());
    }
    if (e.key === 'Escape') {
      if (sel && sel.float && sel.before) cancelFloat();
      else {
        sel = null;
        render();
      }
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
      e.preventDefault();
      deleteSel();
    } else if (e.key === 'Enter' && sel && sel.float) commitFloat();
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') {
      spaceHeld = false;
      if (!pan) stage.classList.remove('panning');
    }
  });
  window.addEventListener('blur', () => {
    clipboardFresh = false;
    spaceHeld = false;
    stage.classList.remove('panning');
  });
  document.addEventListener('paste', async (e) => {
    if (typing(e) || document.querySelector('dialog[open]')) return;
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (clipboard && clipboardFresh) {
      e.preventDefault();
      pasteBlock(clipboard);
    } else if (item) {
      e.preventDefault();
      const img = await imageToPixels(item.getAsFile());
      pasteBlock({ pixels: img.pixels, w: img.w, h: img.h });
    } else if (clipboard) {
      e.preventDefault();
      pasteBlock(clipboard);
    }
  });
  // Dropping a project file or an image anywhere on the page.
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', async (e) => {
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    e.preventDefault();
    if (file.type.startsWith('image/')) openImport(await imageToPixels(file));
    else {
      try {
        openDoc(S.deserialize(JSON.parse(await file.text())), newId());
      } catch (err) {
        setStatus(err.message || 'That file could not be read', true);
      }
    }
  });

  // Write pending changes before the tab goes away.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnClose();
  });
  window.addEventListener('pagehide', flushOnClose);
  // IndexedDB writes are asynchronous and can be cut off when the tab closes, so unsaved work also goes to
  // localStorage synchronously; loadLast picks it up and moves it into IndexedDB.
  function flushOnClose() {
    commitFloat();
    if (!dirty) return;
    try {
      localStorage.setItem('sprite-editor:pending', JSON.stringify({ id: spriteId, data: S.serialize(doc) }));
      localStorage.setItem('sprite-editor:last', spriteId);
    } catch {
      /* too big for localStorage: the IndexedDB write below is the only chance */
    }
    saveNow();
  }

  // ---------- Start ----------
  readColors();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    readColors();
    render();
  });
  new ResizeObserver(resizeCanvas).observe(stage);
  setTool(prefs.tool);
  setSize(prefs.size);
  paintSwatches();
  loadLast();
  requestAnimationFrame(previewTick);
})();
