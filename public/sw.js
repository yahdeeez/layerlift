// sw.js — service worker that keeps the local models cached across visits.
// It only touches model downloads from Hugging Face and the ONNX runtime WASM files.
// Image files and app code are never cached here.

const CACHE_NAME = 'layerlift-models-v1';

const MODEL_PREFIXES = [
  'https://huggingface.co/onnx-community/ormbg-ONNX/',
  'https://huggingface.co/Xenova/segformer_b2_clothes/',
  'https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/',
  'https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/',
];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function shouldCache(request, url) {
  if (request.method !== 'GET') return false;
  if (request.headers.has('range')) return false;
  if (MODEL_PREFIXES.some((prefix) => request.url.startsWith(prefix))) return true;
  // ONNX Runtime WebAssembly / glue files served by this app or its CDN fallback.
  if (url.origin === self.location.origin && /ort-wasm[^/]*\.(wasm|mjs)$/.test(url.pathname)) return true;
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/onnxruntime-web@')) return true;
  return false;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (!shouldCache(request, url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (!response || !response.ok) return response;

      // Read the file fully, then store a copy. Streaming clones of large model files
      // can fail when the worker stops early; a full copy is reliable.
      const buffer = await response.arrayBuffer();
      const headers = new Headers(response.headers);
      headers.delete('content-encoding');
      headers.delete('transfer-encoding');
      headers.set('content-length', String(buffer.byteLength));
      const init = { status: 200, statusText: response.statusText, headers };
      event.waitUntil(cache.put(request, new Response(buffer, init)).catch(() => {}));
      return new Response(buffer, init);
    })()
  );
});
