// Sprite editor core: pixel buffers, drawing shapes, layer compositing, the project file format and an animated GIF
// encoder. No DOM, so site/tests/sprite-core.test.mjs can run it in Node.
// A pixel is a 32-bit number in ImageData byte order on little-endian machines: 0xAABBGGRR. A cell (one layer of one
// frame) is a Uint32Array of width * height pixels.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpriteCore = api;
})(this, function () {
  const TRANSPARENT = 0;

  const rgba = (r, g, b, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  const channels = (px) => [px & 255, (px >>> 8) & 255, (px >>> 16) & 255, px >>> 24];

  const hexToPx = (hex, a = 255) => {
    const h = hex.replace('#', '');
    const n = parseInt(
      h.length === 3
        ? h
            .split('')
            .map((c) => c + c)
            .join('')
        : h.slice(0, 6),
      16,
    );
    return rgba((n >> 16) & 255, (n >> 8) & 255, n & 255, a);
  };
  const pxToHex = (px) => {
    const [r, g, b] = channels(px);
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  };

  // Every point of a line from (x0, y0) to (x1, y1), ends included (Bresenham).
  function linePoints(x0, y0, x1, y1) {
    const pts = [];
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      pts.push([x0, y0]);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
    return pts;
  }

  function rectPoints(x0, y0, x1, y1, filled) {
    const [l, r] = x0 < x1 ? [x0, x1] : [x1, x0];
    const [t, b] = y0 < y1 ? [y0, y1] : [y1, y0];
    const pts = [];
    for (let y = t; y <= b; y++)
      for (let x = l; x <= r; x++) if (filled || y === t || y === b || x === l || x === r) pts.push([x, y]);
    return pts;
  }

  // The ellipse that fits the box with corners (x0, y0) and (x1, y1): a filled mask row by row, and for the outline the
  // mask's pixels that touch a pixel outside it, so the ring has no gaps at any size.
  function ellipsePoints(x0, y0, x1, y1, filled) {
    const [l, r] = x0 < x1 ? [x0, x1] : [x1, x0];
    const [t, b] = y0 < y1 ? [y0, y1] : [y1, y0];
    const w = r - l + 1;
    const h = b - t + 1;
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const rx = w / 2;
    const ry = h / 2;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const dy = (y - cy) / ry;
      const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
      let from = Math.max(0, Math.ceil(cx - half - 1e-9));
      let to = Math.min(w - 1, Math.floor(cx + half + 1e-9));
      if (from > to) [from, to] = [Math.floor(cx), Math.ceil(cx)]; // keep the top and bottom rows, symmetric
      for (let x = from; x <= to; x++) mask[y * w + x] = 1;
    }
    const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
    const pts = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        if (filled || !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1))
          pts.push([l + x, t + y]);
      }
    return pts;
  }

  // Fills the area of (x, y)'s colour that touches it (4-way), or every pixel of that colour when `all` is set.
  // Returns the number of pixels changed.
  function floodFill(cell, w, h, x, y, color, all = false) {
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    const target = cell[y * w + x];
    if (target === color) return 0;
    let n = 0;
    if (all) {
      for (let i = 0; i < cell.length; i++)
        if (cell[i] === target) {
          cell[i] = color;
          n++;
        }
      return n;
    }
    const stack = [y * w + x];
    while (stack.length) {
      const i = stack.pop();
      if (cell[i] !== target) continue;
      cell[i] = color;
      n++;
      const px = i % w;
      if (px > 0) stack.push(i - 1);
      if (px < w - 1) stack.push(i + 1);
      if (i >= w) stack.push(i - w);
      if (i < cell.length - w) stack.push(i + w);
    }
    return n;
  }

  // Moves a cell's pixels by (dx, dy); pixels pushed past the edge are lost, or come round the other side with `wrap`.
  function shift(cell, w, h, dx, dy, wrap = false) {
    const out = new Uint32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let nx = x + dx;
        let ny = y + dy;
        if (wrap) {
          nx = ((nx % w) + w) % w;
          ny = ((ny % h) + h) % h;
        } else if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        out[ny * w + nx] = cell[y * w + x];
      }
    return out;
  }

  function flip(cell, w, h, horizontal) {
    const out = new Uint32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) out[y * w + x] = horizontal ? cell[y * w + (w - 1 - x)] : cell[(h - 1 - y) * w + x];
    return out;
  }

  // Quarter turn clockwise (or anticlockwise with ccw); the result is h wide and w tall.
  function rotate(cell, w, h, ccw = false) {
    const out = new Uint32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const nx = ccw ? y : h - 1 - y;
        const ny = ccw ? w - 1 - x : x;
        out[ny * h + nx] = cell[y * w + x];
      }
    return out;
  }

  // Canvas size change: crop or pad around the anchor (ax, ay each 0 = left/top, 0.5 = centre, 1 = right/bottom).
  function resizeCanvas(cell, w, h, nw, nh, ax = 0, ay = 0) {
    const out = new Uint32Array(nw * nh);
    const ox = Math.round((nw - w) * ax);
    const oy = Math.round((nh - h) * ay);
    for (let y = 0; y < h; y++) {
      const ny = y + oy;
      if (ny < 0 || ny >= nh) continue;
      for (let x = 0; x < w; x++) {
        const nx = x + ox;
        if (nx >= 0 && nx < nw) out[ny * nw + nx] = cell[y * w + x];
      }
    }
    return out;
  }

  // Nearest-neighbour scale to nw x nh.
  function scaleCell(cell, w, h, nw, nh) {
    const out = new Uint32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const sy = Math.min(h - 1, Math.floor((y * h) / nh));
      for (let x = 0; x < nw; x++) out[y * nw + x] = cell[sy * w + Math.min(w - 1, Math.floor((x * w) / nw))];
    }
    return out;
  }

  // Source-over with the source layer's opacity (0–1).
  function blend(d, s, opacity = 1) {
    const sa = ((s >>> 24) / 255) * opacity;
    if (sa <= 0) return d;
    if (sa >= 1) return s;
    const da = (d >>> 24) / 255;
    const oa = sa + da * (1 - sa);
    if (oa <= 0) return 0;
    const mix = (sc, dc) => Math.round((sc * sa + dc * da * (1 - sa)) / oa);
    return rgba(
      mix(s & 255, d & 255),
      mix((s >>> 8) & 255, (d >>> 8) & 255),
      mix((s >>> 16) & 255, (d >>> 16) & 255),
      Math.round(oa * 255),
    );
  }

  // One frame with its visible layers stacked; layers[0] is the bottom layer.
  function composite(doc, frame) {
    const out = new Uint32Array(doc.width * doc.height);
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      const cell = layer.frames[frame];
      const op = layer.opacity ?? 1;
      for (let i = 0; i < out.length; i++) if (cell[i] >>> 24) out[i] = blend(out[i], cell[i], op);
    }
    return out;
  }

  // Distinct opaque colours in use, most used first.
  function colorsInUse(doc, limit = 64) {
    const counts = new Map();
    for (const layer of doc.layers)
      for (const cell of layer.frames)
        for (let i = 0; i < cell.length; i++) {
          const px = cell[i];
          if (px >>> 24 === 0) continue;
          const key = px | 0xff000000;
          counts.set(key >>> 0, (counts.get(key >>> 0) || 0) + 1);
        }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([px]) => px);
  }

  // ---- Project file: JSON with each cell as base64 RGBA bytes ----

  const toBase64 = (cell) => {
    const bytes = new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromBase64 = (b64, length) => {
    const s = atob(b64);
    const bytes = new Uint8Array(length * 4);
    for (let i = 0; i < bytes.length && i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return new Uint32Array(bytes.buffer);
  };

  function serialize(doc) {
    return {
      format: 'crane-sprite',
      version: 1,
      name: doc.name,
      width: doc.width,
      height: doc.height,
      fps: doc.fps,
      palette: doc.palette,
      layers: doc.layers.map((l) => ({
        name: l.name,
        visible: l.visible,
        opacity: l.opacity,
        frames: l.frames.map(toBase64),
      })),
    };
  }

  function deserialize(data) {
    if (!data || data.format !== 'crane-sprite') throw new Error('Not a sprite file from this editor.');
    const { width, height } = data;
    if (!(width > 0 && height > 0 && width <= 1024 && height <= 1024)) throw new Error('Sprite size out of range.');
    const frameCount = data.layers[0]?.frames.length || 1;
    return {
      name: data.name || 'sprite',
      width,
      height,
      fps: data.fps || 8,
      palette: Array.isArray(data.palette) ? data.palette : [],
      layers: data.layers.map((l, i) => ({
        name: l.name || `Layer ${i + 1}`,
        visible: l.visible !== false,
        opacity: typeof l.opacity === 'number' ? l.opacity : 1,
        frames: Array.from({ length: frameCount }, (_, f) =>
          l.frames[f] ? fromBase64(l.frames[f], width * height) : new Uint32Array(width * height),
        ),
      })),
    };
  }

  function cloneDoc(doc) {
    return {
      ...doc,
      palette: doc.palette.slice(),
      layers: doc.layers.map((l) => ({ ...l, frames: l.frames.map((c) => c.slice()) })),
    };
  }

  function newDoc(width = 32, height = 32) {
    return {
      name: 'sprite',
      width,
      height,
      fps: 8,
      palette: [],
      layers: [{ name: 'Layer 1', visible: true, opacity: 1, frames: [new Uint32Array(width * height)] }],
    };
  }

  // ---- Animated GIF (GIF89a) ----

  // GIF variable-length-code LZW, after omggif's encoder (MIT): emits codes LSB first.
  function lzw(indices, minCodeSize, out) {
    const clearCode = 1 << minCodeSize;
    const eoi = clearCode + 1;
    let next = eoi + 1;
    let size = minCodeSize + 1;
    let cur = 0;
    let shiftBits = 0;
    const bytes = [];
    const emit = (code) => {
      cur |= code << shiftBits;
      shiftBits += size;
      while (shiftBits >= 8) {
        bytes.push(cur & 255);
        cur >>>= 8;
        shiftBits -= 8;
      }
    };
    let table = new Map();
    emit(clearCode);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const code = table.get(key);
      if (code !== undefined) {
        prefix = code;
        continue;
      }
      emit(prefix);
      if (next === 4096) {
        emit(clearCode);
        next = eoi + 1;
        size = minCodeSize + 1;
        table = new Map();
      } else {
        if (next >= 1 << size) size++;
        table.set(key, next++);
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    if (shiftBits > 0) bytes.push(cur & 255);
    out.push(minCodeSize);
    for (let i = 0; i < bytes.length; i += 255) {
      const chunk = bytes.slice(i, i + 255);
      out.push(chunk.length, ...chunk);
    }
    out.push(0);
  }

  // frames: flattened Uint32Array pixels, all w x h. Pixels under half opacity become transparent (GIF has one
  // transparent index and no partial alpha). Over 255 colours, colours are merged by dropping low bits until they fit.
  function encodeGif(frames, w, h, { fps = 8, scale = 1, loop = 0 } = {}) {
    let bitsDropped = 0;
    let keyOf;
    let palette;
    for (;;) {
      const s = bitsDropped;
      keyOf = (px) => {
        const r = (px & 255) >> s;
        const g = ((px >>> 8) & 255) >> s;
        const b = ((px >>> 16) & 255) >> s;
        return (r << 16) | (g << 8) | b;
      };
      palette = new Map();
      let overflow = false;
      for (const f of frames) {
        for (let i = 0; i < f.length; i++) {
          if (f[i] >>> 24 < 128) continue;
          const k = keyOf(f[i]);
          if (!palette.has(k)) {
            palette.set(k, palette.size + 1);
            if (palette.size > 255) {
              overflow = true;
              break;
            }
          }
        }
        if (overflow) break;
      }
      if (!overflow) break;
      bitsDropped++;
    }
    const count = palette.size + 1;
    let bits = 1;
    while (1 << bits < count) bits++;
    const tableSize = 1 << bits;
    const W = w * scale;
    const H = h * scale;
    const out = [];
    const str = (s) => {
      for (const c of s) out.push(c.charCodeAt(0));
    };
    const u16 = (n) => out.push(n & 255, (n >> 8) & 255);

    str('GIF89a');
    u16(W);
    u16(H);
    out.push(0x80 | ((bits - 1) << 4) | (bits - 1), 0, 0);
    const table = new Uint8Array(tableSize * 3);
    const lift = (v) => (bitsDropped ? Math.min(255, (v << bitsDropped) | ((1 << bitsDropped) >> 1)) : v);
    for (const [k, idx] of palette) {
      table[idx * 3] = lift((k >> 16) & 255);
      table[idx * 3 + 1] = lift((k >> 8) & 255);
      table[idx * 3 + 2] = lift(k & 255);
    }
    out.push(...table);
    if (frames.length > 1) {
      out.push(0x21, 0xff, 0x0b);
      str('NETSCAPE2.0');
      out.push(3, 1);
      u16(loop);
      out.push(0);
    }
    const delay = Math.max(2, Math.round(100 / fps));
    for (const f of frames) {
      out.push(0x21, 0xf9, 4, (2 << 2) | 1);
      u16(delay);
      out.push(0, 0);
      out.push(0x2c);
      u16(0);
      u16(0);
      u16(W);
      u16(H);
      out.push(0);
      const indices = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        const sy = Math.floor(y / scale) * w;
        for (let x = 0; x < W; x++) {
          const px = f[sy + Math.floor(x / scale)];
          indices[y * W + x] = px >>> 24 < 128 ? 0 : palette.get(keyOf(px));
        }
      }
      lzw(indices, Math.max(2, bits), out);
    }
    out.push(0x3b);
    return new Uint8Array(out);
  }

  return {
    TRANSPARENT,
    rgba,
    channels,
    hexToPx,
    pxToHex,
    linePoints,
    rectPoints,
    ellipsePoints,
    floodFill,
    shift,
    flip,
    rotate,
    resizeCanvas,
    scaleCell,
    blend,
    composite,
    colorsInUse,
    serialize,
    deserialize,
    cloneDoc,
    newDoc,
    encodeGif,
    toBase64,
    fromBase64,
  };
});
