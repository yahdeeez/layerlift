// objectWorker.js
// Runs local segmentation models in a Web Worker so the page stays responsive.
// Model files are downloaded from Hugging Face on first use and cached by the browser.

import { pipeline, RawImage } from '@huggingface/transformers';

const MODELS = {
  // Background removal: one soft foreground mask.
  subject: { task: 'background-removal', id: 'onnx-community/ormbg-ONNX', dtype: 'q8' },
  // Semantic segmentation: many named class masks.
  clothes: { task: 'image-segmentation', id: 'Xenova/segformer_b2_clothes', dtype: 'q8' },
  scene: { task: 'image-segmentation', id: 'Xenova/segformer-b0-finetuned-ade-512-512', dtype: 'q8' },
};

const pipelines = new Map();
let lastProgressAt = 0;
let activeId = 0;

function sendProgress(info) {
  if (!info) return;
  if (info.status === 'progress' || info.status === 'progress_total') {
    const now = Date.now();
    if (now - lastProgressAt > 120 || info.progress >= 100) {
      lastProgressAt = now;
      self.postMessage({ type: 'progress', id: activeId, progress: info.progress || 0, file: info.file || '' });
    }
  } else if (info.status === 'ready') {
    self.postMessage({ type: 'progress', id: activeId, progress: 100, file: '' });
  }
}

function getPipeline(modelKey) {
  if (!pipelines.has(modelKey)) {
    const model = MODELS[modelKey] || MODELS.subject;
    const promise = pipeline(model.task, model.id, {
      dtype: model.dtype,
      device: 'wasm',
      progress_callback: sendProgress,
    }).catch((err) => {
      // Let a later attempt retry a failed download.
      pipelines.delete(modelKey);
      throw err;
    });
    pipelines.set(modelKey, promise);
  }
  return pipelines.get(modelKey);
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'segment') return;
  const { id, width, height, pixels } = msg;
  const modelKey = MODELS[msg.model] ? msg.model : 'subject';
  activeId = id;

  try {
    self.postMessage({ type: 'stage', id, stage: 'model' });
    const pipe = await getPipeline(modelKey);

    self.postMessage({ type: 'stage', id, stage: 'inference' });
    const image = new RawImage(new Uint8ClampedArray(pixels), width, height, 4);

    if (modelKey === 'subject') {
      const output = await pipe(image);
      // The background-removal pipeline returns the input with the soft mask in alpha.
      const alpha = new Uint8ClampedArray(output.width * output.height);
      const data = output.data;
      for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
      self.postMessage(
        { type: 'result', id, kind: 'matte', alpha, width: output.width, height: output.height },
        [alpha.buffer]
      );
    } else {
      const segments = await pipe(image);
      const out = [];
      const transfer = [];
      for (const seg of segments) {
        const mask = seg && seg.mask;
        if (!mask || !mask.width || !mask.height || !mask.data) continue;
        const channels = Math.max(1, Math.round(mask.data.length / (mask.width * mask.height)));
        const data = new Uint8Array(mask.data.length);
        data.set(mask.data);
        out.push({
          label: seg.label || 'Object',
          width: mask.width,
          height: mask.height,
          channels,
          data,
        });
        transfer.push(data.buffer);
      }
      self.postMessage({ type: 'result', id, kind: 'segments', segments: out, width, height }, transfer);
    }
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String((err && err.message) || err) });
  }
};
