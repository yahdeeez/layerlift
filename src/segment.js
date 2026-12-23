// segment.js
// Splits an image into regions that can become layers.
//
// Steps:
//   1. Group pixels into color clusters with k-means (cheap "redmean" color distance).
//   2. Smooth the label map with a majority filter to remove speckles.
//   3. Find connected components (8-connected regions) of each color cluster.
//   4. Merge tiny regions into their neighbours, and merge the smallest regions
//      until the layer count is at or below "maxLayers".
//
// The output is a region id per pixel plus a small table of region facts.

export const TRANSPARENT = 255;

const MAX_SAMPLES = 20000;
const KMEANS_ITERATIONS = 18;
const ALPHA_CUTOFF = 16;
const CLEANUP_PASSES = 2;
const MAX_CLEANUP_ROUNDS = 80;

function colorDistance(r1, g1, b1, r2, g2, b2) {
  // "Redmean" distance: a fast approximation of how different two colors look.
  const rm = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
}

function kmeans(data, n, k) {
  let visibleCount = 0;
  for (let i = 0; i < n; i++) {
    if (data[i * 4 + 3] >= ALPHA_CUTOFF) visibleCount++;
  }
  if (visibleCount === 0) return { cr: new Float64Array(0), cg: new Float64Array(0), cb: new Float64Array(0), count: 0 };

  // Sample visible pixels evenly so clustering stays fast on big images.
  const step = Math.max(1, Math.floor(visibleCount / MAX_SAMPLES));
  const samples = [];
  let seen = 0;
  for (let i = 0; i < n; i++) {
    if (data[i * 4 + 3] < ALPHA_CUTOFF) continue;
    if (seen % step === 0) {
      const o = i * 4;
      samples.push([data[o], data[o + 1], data[o + 2]]);
    }
    seen++;
  }

  const m = samples.length;
  const cr = new Float64Array(k);
  const cg = new Float64Array(k);
  const cb = new Float64Array(k);

  // First centre: the sample closest to the average color.
  let mr = 0;
  let mg = 0;
  let mb = 0;
  for (const s of samples) {
    mr += s[0];
    mg += s[1];
    mb += s[2];
  }
  mr /= m;
  mg /= m;
  mb /= m;

  let firstIdx = 0;
  let firstDist = Infinity;
  for (let i = 0; i < m; i++) {
    const s = samples[i];
    const d = colorDistance(s[0], s[1], s[2], mr, mg, mb);
    if (d < firstDist) {
      firstDist = d;
      firstIdx = i;
    }
  }

  // Remaining centres: farthest-point sampling (deterministic, good spread).
  const chosen = new Uint8Array(m);
  let centroidCount = 0;
  const pick = (idx) => {
    chosen[idx] = 1;
    cr[centroidCount] = samples[idx][0];
    cg[centroidCount] = samples[idx][1];
    cb[centroidCount] = samples[idx][2];
    centroidCount++;
  };
  pick(firstIdx);

  while (centroidCount < k) {
    let nextIdx = -1;
    let nextDist = -1;
    for (let i = 0; i < m; i++) {
      if (chosen[i]) continue;
      const s = samples[i];
      let minD = Infinity;
      for (let c = 0; c < centroidCount; c++) {
        const d = colorDistance(s[0], s[1], s[2], cr[c], cg[c], cb[c]);
        if (d < minD) minD = d;
      }
      if (minD > nextDist) {
        nextDist = minD;
        nextIdx = i;
      }
    }
    if (nextIdx < 0) break;
    pick(nextIdx);
  }

  if (centroidCount <= 1) return { cr, cg, cb, count: centroidCount };

  // Lloyd iterations: assign samples to nearest centre, move centres to the average.
  const assign = new Int32Array(m).fill(-1);
  const sumR = new Float64Array(centroidCount);
  const sumG = new Float64Array(centroidCount);
  const sumB = new Float64Array(centroidCount);
  const sumN = new Float64Array(centroidCount);

  for (let it = 0; it < KMEANS_ITERATIONS; it++) {
    sumR.fill(0);
    sumG.fill(0);
    sumB.fill(0);
    sumN.fill(0);
    let changed = false;

    for (let i = 0; i < m; i++) {
      const s = samples[i];
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < centroidCount; c++) {
        const d = colorDistance(s[0], s[1], s[2], cr[c], cg[c], cb[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      if (assign[i] !== best) {
        assign[i] = best;
        changed = true;
      }
      sumR[best] += s[0];
      sumG[best] += s[1];
      sumB[best] += s[2];
      sumN[best]++;
    }

    for (let c = 0; c < centroidCount; c++) {
      if (sumN[c] > 0) {
        cr[c] = sumR[c] / sumN[c];
        cg[c] = sumG[c] / sumN[c];
        cb[c] = sumB[c] / sumN[c];
      } else {
        // Empty cluster: move it onto the sample that fits its current centre worst.
        let worstIdx = -1;
        let worstD = -1;
        for (let i = 0; i < m; i++) {
          const s = samples[i];
          const a = assign[i];
          const d = colorDistance(s[0], s[1], s[2], cr[a], cg[a], cb[a]);
          if (d > worstD) {
            worstD = d;
            worstIdx = i;
          }
        }
        if (worstIdx >= 0) {
          cr[c] = samples[worstIdx][0];
          cg[c] = samples[worstIdx][1];
          cb[c] = samples[worstIdx][2];
          changed = true;
        }
      }
    }

    if (!changed && it > 0) break;
  }

  return { cr, cg, cb, count: centroidCount };
}

function quantizeColors(data, n, k) {
  const labels = new Uint8Array(n).fill(TRANSPARENT);
  const { cr, cg, cb, count } = kmeans(data, n, k);
  if (!count) return labels;

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3] < ALPHA_CUTOFF) continue;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    let best = 0;
    let bestD = Infinity;
    for (let c = 0; c < count; c++) {
      const rm = (r + cr[c]) * 0.5;
      const dr = r - cr[c];
      const dg = g - cg[c];
      const db = b - cb[c];
      const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    labels[i] = best;
  }
  return labels;
}

function majorityFilter(labels, W, H) {
  const N = W * H;
  const out = new Uint8Array(N);
  const counts = new Uint16Array(256);
  const used = [];

  for (let y = 0; y < H; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y < H - 1 ? y + 1 : H - 1;
    for (let x = 0; x < W; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < W - 1 ? x + 1 : W - 1;
      const p = y * W + x;
      const own = labels[p];

      used.length = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * W;
        for (let xx = x0; xx <= x1; xx++) {
          const lab = labels[row + xx];
          if (counts[lab] === 0) used.push(lab);
          counts[lab]++;
        }
      }

      let best = own;
      let bestCount = counts[own];
      for (const lab of used) {
        if (counts[lab] > bestCount) {
          bestCount = counts[lab];
          best = lab;
        }
      }
      for (const lab of used) counts[lab] = 0;
      out[p] = best;
    }
  }
  return out;
}

function findComponents(labels, W, H) {
  const N = W * H;
  const compOf = new Int32Array(N).fill(-1);
  const compSizes = [];
  const compLabels = [];
  const stack = new Int32Array(N);
  let count = 0;

  for (let start = 0; start < N; start++) {
    if (compOf[start] !== -1) continue;
    const label = labels[start];
    let sp = 0;
    stack[sp++] = start;
    compOf[start] = count;
    let size = 0;

    while (sp > 0) {
      const p = stack[--sp];
      size++;
      const x = p % W;
      const y = (p - x) / W;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y < H - 1 ? y + 1 : H - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x < W - 1 ? x + 1 : W - 1;

      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * W;
        for (let xx = x0; xx <= x1; xx++) {
          const q = row + xx;
          if (compOf[q] === -1 && labels[q] === label) {
            compOf[q] = count;
            stack[sp++] = q;
          }
        }
      }
    }

    compSizes.push(size);
    compLabels.push(label);
    count++;
  }

  return { compOf, compSizes, compLabels, count };
}

function mergeMarked(labels, W, H, info, marked, numColors) {
  const N = W * H;
  const { compOf, compLabels, count } = info;
  const countsByComp = new Map();

  // For each marked component, count which cluster labels sit on its border.
  for (let p = 0; p < N; p++) {
    const cid = compOf[p];
    if (!marked[cid]) continue;
    const x = p % W;
    const y = (p - x) / W;
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y < H - 1 ? y + 1 : H - 1;
    const x0 = x > 0 ? x - 1 : 0;
    const x1 = x < W - 1 ? x + 1 : W - 1;

    for (let yy = y0; yy <= y1; yy++) {
      const row = yy * W;
      for (let xx = x0; xx <= x1; xx++) {
        const ncid = compOf[row + xx];
        if (ncid === cid || marked[ncid]) continue;
        const lab = compLabels[ncid];
        if (lab === TRANSPARENT) continue;
        let counts = countsByComp.get(cid);
        if (!counts) {
          counts = new Uint32Array(numColors);
          countsByComp.set(cid, counts);
        }
        counts[lab]++;
      }
    }
  }

  const targetForComp = new Int32Array(count).fill(-1);
  let merged = 0;
  for (const [cid, counts] of countsByComp) {
    let best = -1;
    let bestCount = 0;
    for (let l = 0; l < numColors; l++) {
      if (counts[l] > bestCount) {
        bestCount = counts[l];
        best = l;
      }
    }
    if (best >= 0) {
      targetForComp[cid] = best;
      merged++;
    }
  }

  // Write the chosen labels back; unmarked pixels get their canonical label.
  for (let p = 0; p < N; p++) {
    const cid = compOf[p];
    const target = targetForComp[cid];
    labels[p] = target >= 0 ? target : compLabels[cid];
  }
  return merged > 0;
}

function cleanupRegions(labels, W, H, { colors, maxLayers, minArea }) {
  let info = findComponents(labels, W, H);

  for (let round = 0; round < MAX_CLEANUP_ROUNDS; round++) {
    const visibleComps = [];
    for (let c = 0; c < info.count; c++) {
      if (info.compLabels[c] !== TRANSPARENT) visibleComps.push(c);
    }

    const marked = new Uint8Array(info.count);
    let markedCount = 0;

    // Rule 1: tiny regions are merged into a neighbour.
    for (const c of visibleComps) {
      if (info.compSizes[c] < minArea) {
        marked[c] = 1;
        markedCount++;
      }
    }

    // Rule 2: too many regions? Mark all but the largest "maxLayers" ones.
    if (visibleComps.length > maxLayers) {
      const sorted = visibleComps.slice().sort((a, b) => info.compSizes[a] - info.compSizes[b]);
      const keep = new Set(sorted.slice(sorted.length - maxLayers));
      for (const c of sorted) {
        if (!keep.has(c) && !marked[c]) {
          marked[c] = 1;
          markedCount++;
        }
      }
    }

    if (markedCount === 0) return info;

    const changed = mergeMarked(labels, W, H, info, marked, colors);
    if (!changed) return info;
    info = findComponents(labels, W, H);
  }

  return info;
}

function extractRegions(data, W, H, info) {
  const N = W * H;
  const { compOf, compLabels, count } = info;
  const vis = new Int32Array(count);
  const sumR = new Float64Array(count);
  const sumG = new Float64Array(count);
  const sumB = new Float64Array(count);
  const minX = new Int32Array(count).fill(W);
  const minY = new Int32Array(count).fill(H);
  const maxX = new Int32Array(count).fill(-1);
  const maxY = new Int32Array(count).fill(-1);

  for (let p = 0; p < N; p++) {
    const cid = compOf[p];
    if (compLabels[cid] === TRANSPARENT) continue;
    const o = p * 4;
    if (data[o + 3] < ALPHA_CUTOFF) continue;
    vis[cid]++;
    sumR[cid] += data[o];
    sumG[cid] += data[o + 1];
    sumB[cid] += data[o + 2];
    const x = p % W;
    const y = (p - x) / W;
    if (x < minX[cid]) minX[cid] = x;
    if (x > maxX[cid]) maxX[cid] = x;
    if (y < minY[cid]) minY[cid] = y;
    if (y > maxY[cid]) maxY[cid] = y;
  }

  const regions = [];
  const compToRegion = new Int32Array(count).fill(-1);
  for (let c = 0; c < count; c++) {
    if (vis[c] === 0) continue;
    const id = regions.length;
    compToRegion[c] = id;
    regions.push({
      id,
      area: vis[c],
      color: [Math.round(sumR[c] / vis[c]), Math.round(sumG[c] / vis[c]), Math.round(sumB[c] / vis[c])],
      bounds: {
        x: minX[c],
        y: minY[c],
        w: maxX[c] - minX[c] + 1,
        h: maxY[c] - minY[c] + 1,
      },
    });
  }

  const regionIds = new Int32Array(N).fill(-1);
  for (let p = 0; p < N; p++) regionIds[p] = compToRegion[compOf[p]];

  return { width: W, height: H, regionIds, regions };
}

/**
 * Split image data into regions.
 * @param {ImageData} imageData
 * @param {{ colors?: number, maxLayers?: number }} options
 * @returns {{ width: number, height: number, regionIds: Int32Array, regions: Array }}
 */
export function splitImageIntoRegions(imageData, options = {}) {
  const { width: W, height: H, data } = imageData;
  const N = W * H;
  const colors = Math.max(2, Math.min(8, Math.round(options.colors ?? 4)));
  const maxLayers = Math.max(1, Math.min(24, Math.round(options.maxLayers ?? 8)));

  let labels = quantizeColors(data, N, colors);
  for (let pass = 0; pass < CLEANUP_PASSES; pass++) {
    labels = majorityFilter(labels, W, H);
  }

  const minArea = Math.max(20, Math.round(N * 0.00025));
  const info = cleanupRegions(labels, W, H, { colors, maxLayers, minArea });
  return extractRegions(data, W, H, info);
}
