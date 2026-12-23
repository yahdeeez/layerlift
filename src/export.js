// export.js
// Builds downloadable files from the current layers: PSD, merged PNG and a ZIP of layer PNGs.

import { writePsd } from 'ag-psd';
import JSZip from 'jszip';

/** Draw all visible layers, in order, onto one transparent canvas. */
export function renderComposite(layers, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  for (const layer of layers) {
    if (!layer.visible) continue;
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(layer.canvas, layer.x, layer.y);
  }
  ctx.globalAlpha = 1;
  return canvas;
}

/**
 * Build a layered Photoshop file.
 * layers are ordered bottom -> top, which is the order PSD stores layer records in.
 */
export function buildPsd(layers, width, height) {
  const psd = {
    width,
    height,
    canvas: renderComposite(layers, width, height),
    children: layers.map((layer) => ({
      name: layer.name,
      canvas: layer.canvas,
      left: layer.x,
      top: layer.y,
      opacity: layer.opacity,
      hidden: !layer.visible,
    })),
  };
  return writePsd(psd, { generateThumbnail: true, noBackground: true });
}

export function downloadPsd(layers, width, height, filename = 'layers.psd') {
  const buffer = buildPsd(layers, width, height);
  downloadBlob(new Blob([buffer], { type: 'image/vnd.adobe.photoshop' }), filename);
}

export async function downloadMergedPng(layers, width, height, filename = 'merged.png') {
  const blob = await canvasToBlob(renderComposite(layers, width, height));
  downloadBlob(blob, filename);
}

export async function downloadLayersZip(layers, width, height, filename = 'layers.zip') {
  const zip = new JSZip();
  const folder = zip.folder('layers');
  const manifest = { width, height, order: 'bottom to top', layers: [] };

  layers.forEach((layer, index) => {
    // Pad the layer back to the full canvas so every PNG lines up exactly.
    const full = document.createElement('canvas');
    full.width = width;
    full.height = height;
    full.getContext('2d').drawImage(layer.canvas, layer.x, layer.y);

    const fileName = `${String(index + 1).padStart(2, '0')}-${safeFileName(layer.name)}.png`;
    folder.file(fileName, pngBase64(full), { base64: true });
    manifest.layers.push({
      order: index + 1,
      name: layer.name,
      file: `layers/${fileName}`,
      x: layer.x,
      y: layer.y,
      opacity: Math.round(layer.opacity * 100) / 100,
      visible: layer.visible,
    });
  });

  const preview = renderComposite(layers, width, height);
  zip.file('preview.png', pngBase64(preview), { base64: true });
  zip.file('layers.json', JSON.stringify(manifest, null, 2));

  const blob = await zip.generateAsync({ type: 'blob' });
  downloadBlob(blob, filename);
}

function pngBase64(canvas) {
  return canvas.toDataURL('image/png').split(',')[1];
}

function safeFileName(name) {
  const cleaned = name
    .trim()
    .replace(/[^a-z0-9-_ ]/gi, '')
    .replace(/\s+/g, '-')
    .toLowerCase();
  return cleaned || 'layer';
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not create the PNG.'));
    }, 'image/png');
  });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
