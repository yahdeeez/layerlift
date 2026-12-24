// textWorker.js
// Runs a local text line detector (PaddleOCR PP-OCRv5 mobile det, ONNX) in a
// Web Worker. The model is downloaded from Hugging Face on first use and kept
// in the browser cache by the service worker.

import * as ort from 'onnxruntime-web';
import { preprocess, decodeTextBoxes } from './textDetect.js';

const MODEL_URL =
  'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx';

// Use the same ONNX Runtime WebAssembly files that Transformers.js uses for the
// object models. The service worker caches them from this CDN.
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;

let sessionPromise = null;
let activeId = 0;
let lastProgressAt = 0;

function postProgress(progress) {
  const now = Date.now();
  if (now - lastProgressAt < 120 && progress < 100) return;
  lastProgressAt = now;
  self.postMessage({ type: 'progress', id: activeId, progress });
}

async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      postProgress(0);
      const response = await fetch(MODEL_URL);
      if (!response.ok) {
        throw new Error(`Could not download the text model (HTTP ${response.status}).`);
      }
      const total = Number(response.headers.get('content-length')) || 0;
      let bytes;
      if (response.body && response.body.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let received = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.length;
          if (total > 0) postProgress(Math.min(99, Math.round((received / total) * 100)));
        }
        bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
      } else {
        bytes = new Uint8Array(await response.arrayBuffer());
      }
      postProgress(100);
      return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    })().catch((err) => {
      // Let a later attempt retry a failed download.
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || msg.type !== 'detect') return;
  const { id, width, height, pixels } = msg;
  activeId = id;

  try {
    self.postMessage({ type: 'stage', id, stage: 'model' });
    const session = await getSession();

    self.postMessage({ type: 'stage', id, stage: 'inference' });
    const input = preprocess(new Uint8ClampedArray(pixels), width, height);
    const tensor = new ort.Tensor('float32', input.data, [1, 3, input.height, input.width]);
    const feeds = { [session.inputNames[0]]: tensor };
    const output = await session.run(feeds);
    const map = output[session.outputNames[0]];
    const dims = map.dims;
    const mapH = dims[dims.length - 2];
    const mapW = dims[dims.length - 1];
    const prob = map.data instanceof Float32Array ? map.data : Float32Array.from(map.data);
    if (prob.length < mapW * mapH) throw new Error('The text model gave an unexpected output shape.');

    const boxes = decodeTextBoxes(prob, mapW, mapH, width, height);
    self.postMessage({ type: 'result', id, kind: 'boxes', boxes });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String((err && err.message) || err) });
  }
};
