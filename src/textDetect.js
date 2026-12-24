// textDetect.js
// Pure image helpers for the text mode: DBNet input preparation and box decoding.
// No DOM is used here, so the same code runs in the worker and in Node tests.

const MAX_SIDE = 960;
const MULTIPLE = 32;
const MEAN = [0.485, 0.456, 0.406]; // applied to B, G, R (PaddleOCR uses BGR)
const STD = [0.229, 0.224, 0.225];

/**
 * Resize the image (bilinear) to the network input size and build a float32
 * NCHW tensor in BGR order, ImageNet-normalised. Returns the tensor data and
 * the width/height it was built for.
 */
export function preprocess(pixels, W, H, maxSide = MAX_SIDE) {
  const longSide = Math.max(W, H);
  const scale = Math.min(1, maxSide / longSide);
  let rw = Math.max(1, Math.round(W * scale));
  let rh = Math.max(1, Math.round(H * scale));
  // DBNet needs both sides to be multiples of 32.
  const netW = Math.max(MULTIPLE, Math.round(rw / MULTIPLE) * MULTIPLE);
  const netH = Math.max(MULTIPLE, Math.round(rh / MULTIPLE) * MULTIPLE);

  const data = new Float32Array(3 * netW * netH);
  const plane = netW * netH;
  // The image is resized directly to netW x netH (PaddleOCR stretches to the
  // rounded size), so boxes map back with W/netW and H/netH.
  const sx = W / netW;
  const sy = H / netH;

  for (let y = 0; y < netH; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(H - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < netW; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(W - 1, x0 + 1);
      const wx = fx - x0;

      const p00 = (y0 * W + x0) * 4;
      const p01 = (y0 * W + x1) * 4;
      const p10 = (y1 * W + x0) * 4;
      const p11 = (y1 * W + x1) * 4;

      const w00 = (1 - wx) * (1 - wy);
      const w01 = wx * (1 - wy);
      const w10 = (1 - wx) * wy;
      const w11 = wx * wy;

      // Channel order is BGR to match the PaddleOCR detection model.
      const b = pixels[p00] * w00 + pixels[p01] * w01 + pixels[p10] * w10 + pixels[p11] * w11;
      const g = pixels[p00 + 1] * w00 + pixels[p01 + 1] * w01 + pixels[p10 + 1] * w10 + pixels[p11 + 1] * w11;
      const r = pixels[p00 + 2] * w00 + pixels[p01 + 2] * w01 + pixels[p10 + 2] * w10 + pixels[p11 + 2] * w11;
      const alpha = pixels[p00 + 3] * w00 + pixels[p01 + 3] * w01 + pixels[p10 + 3] * w10 + pixels[p11 + 3] * w11;

      // Transparent pixels are treated as white paper.
      const bg = 255 - alpha;
      const i = y * netW + x;
      data[i] = ((b + bg) / 255 - MEAN[0]) / STD[0];
      data[i + plane] = ((g + bg) / 255 - MEAN[1]) / STD[1];
      data[i + 2 * plane] = ((r + bg) / 255 - MEAN[2]) / STD[2];
    }
  }

  return { data, width: netW, height: netH };
}

/**
 * Turn the model's text probability map into text line boxes in source image
 * pixels. DBNet gives a "shrunk" text area; each region is grown by the
 * unclip ratio to cover the whole line.
 */
export function decodeTextBoxes(prob, mapW, mapH, W, H, options = {}) {
  const threshold = options.threshold ?? 0.3;
  const boxThreshold = options.boxThreshold ?? 0.6;
  const minPixels = options.minPixels ?? 6;
  const unclipRatio = options.unclipRatio ?? 1.5;
  const minWidth = options.minWidth ?? 4;
  const minHeight = options.minHeight ?? 4;

  const N = mapW * mapH;
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const boxes = [];
  const rx = W / mapW;
  const ry = H / mapH;

  for (let start = 0; start < N; start++) {
    if (seen[start] || prob[start] <= threshold) continue;

    // Flood fill one connected text region (8-connected).
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let count = 0;
    let sum = 0;
    let minX = mapW;
    let minY = mapH;
    let maxX = -1;
    let maxY = -1;

    while (sp > 0) {
      const p = stack[--sp];
      const x = p % mapW;
      const y = (p - x) / mapW;
      const v = prob[p];
      count++;
      sum += v;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < mapH - 1 ? y + 1 : mapH - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < mapW - 1 ? x + 1 : mapW - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * mapW;
        for (let xx = x0; xx <= x1; xx++) {
          const q = row + xx;
          if (!seen[q] && prob[q] > threshold) {
            seen[q] = 1;
            stack[sp++] = q;
          }
        }
      }
    }

    if (count < minPixels) continue;
    const score = sum / count;
    if (score < boxThreshold) continue;

    // The probability region is the shrunk text shape. Grow it like PaddleOCR:
    // distance = area * ratio / perimeter. For an axis-aligned box this is a
    // simple padding on every side.
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const pad = (bw * bh * unclipRatio) / (2 * (bw + bh));

    const x0 = Math.max(0, Math.floor((minX - pad) * rx));
    const y0 = Math.max(0, Math.floor((minY - pad) * ry));
    const x1 = Math.min(W, Math.ceil((maxX + 1 + pad) * rx));
    const y1 = Math.min(H, Math.ceil((maxY + 1 + pad) * ry));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < minWidth || h < minHeight) continue;

    boxes.push({ x: x0, y: y0, w, h, score });
  }

  return sortAndMergeBoxes(boxes);
}

export function sortAndMergeBoxes(input) {
  const boxes = input.map((b) => ({ ...b }));
  // Extra pixels around a box when it is used for cropping and cutting.
  const pad = 2;
  const grown = boxes.map((b) => ({
    x: Math.max(0, b.x - pad),
    y: Math.max(0, b.y - pad),
    w: b.w + pad * 2,
    h: b.h + pad * 2,
    score: b.score,
  }));

  // Merge pieces of the same text line that the model split (for example
  // characters of one word with a tiny gap between them).
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < grown.length; i++) {
      for (let j = i + 1; j < grown.length; j++) {
        const a = grown[i];
        const b = grown[j];
        const top = Math.max(a.y, b.y);
        const bottom = Math.min(a.y + a.h, b.y + b.h);
        const overlapY = bottom - top;
        const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
        const minH = Math.min(a.h, b.h);
        const onSameLine = overlapY >= minH * 0.6;
        const closeX = gapX <= Math.max(2, minH * 0.35);
        if (!onSameLine || !closeX) continue;
        const nx0 = Math.min(a.x, b.x);
        const ny0 = Math.min(a.y, b.y);
        const nx1 = Math.max(a.x + a.w, b.x + b.w);
        const ny1 = Math.max(a.y + a.h, b.y + b.h);
        grown[i] = {
          x: nx0,
          y: ny0,
          w: nx1 - nx0,
          h: ny1 - ny0,
          score: Math.min(a.score, b.score),
        };
        grown.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }

  // Remove boxes that sit almost fully inside a bigger box.
  const kept = grown.filter((box, index) => {
    return !grown.some((other, oi) => {
      if (oi === index) return false;
      if (other.w * other.h < box.w * box.h) return false;
      const ix = Math.max(0, Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x));
      const iy = Math.max(0, Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y));
      const inter = ix * iy;
      return inter >= box.w * box.h * 0.8;
    });
  });

  // Reading order: top to bottom, then left to right.
  kept.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  return kept;
}
