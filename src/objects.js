// objects.js
// Turns a soft subject mask (0 = background, 255 = subject) into layer regions.
//
// A pixel with mask >= threshold is a subject pixel. Connected subject pixels form
// one subject; small or extra subjects are folded back into the background.
// Region 0 is always the background. Regions 1..n are the subjects, largest first.

export function splitMatte(mask, W, H, options = {}) {
  const N = W * H;
  const threshold = options.threshold ?? 128;
  const minSubjectRatio = options.minSubjectRatio ?? 0.004;
  const maxSubjects = Math.max(1, options.maxSubjects ?? 5);
  const minArea = Math.max(250, Math.round(N * minSubjectRatio));

  // 1. Connected components (8-connected) of subject pixels.
  const compOf = new Int32Array(N).fill(-1);
  const compSizes = [];
  const stack = new Int32Array(N);
  let count = 0;

  for (let start = 0; start < N; start++) {
    if (compOf[start] !== -1 || mask[start] < threshold) continue;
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
          if (compOf[q] === -1 && mask[q] >= threshold) {
            compOf[q] = count;
            stack[sp++] = q;
          }
        }
      }
    }

    compSizes.push(size);
    count++;
  }

  // 2. Keep the biggest subjects only.
  const eligible = [];
  for (let c = 0; c < count; c++) {
    if (compSizes[c] >= minArea) eligible.push(c);
  }
  eligible.sort((a, b) => compSizes[b] - compSizes[a]);
  const kept = eligible.slice(0, maxSubjects);

  const compToRegion = new Int32Array(count).fill(0);
  kept.forEach((comp, index) => {
    compToRegion[comp] = index + 1;
  });

  // 3. One region id per pixel (0 = background).
  const regionIds = new Int32Array(N);
  for (let p = 0; p < N; p++) {
    const c = compOf[p];
    regionIds[p] = c >= 0 ? compToRegion[c] : 0;
  }

  return { regionIds, subjectCount: kept.length };
}
