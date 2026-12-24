# LayerLift — split an image into editable layers

LayerLift is a small browser app. It takes one picture and breaks it into
separate layers, like Photoshop's layer panel. You can then move, hide,
rename, reorder and change the opacity of each layer, paint on a layer with
a brush or eraser, undo and redo your changes, and export the result as a
layered `.psd` file, a flat PNG, or a ZIP of transparent PNGs.

There are three split modes:

- **By colors** — groups pixels by color and connected region. Works on
  any image and runs instantly.
- **By objects** — runs a local AI model in the browser. Pick one of three
  models:
  - **Main subject + background** — a **Background** layer and one
    **Subject** layer per main subject.
  - **Clothes and body parts** — named layers such as **Hair**, **Face**,
    **Upper clothes**, **Pants**, **Shoes** and **Bag**.
  - **Scene classes** — named layers such as **Sky**, **Mountain**,
    **Ground**, **Building**, **Tree** and **Person**.
- **By text** — runs a local text detection model in the browser. It finds
  text lines on cards, documents and signs and puts each line on its own
  pixel layer (`Text line 1`, `Text line 2`, …). It does not read or
  change the text.

Everything runs in the browser. No server, no account, no image upload.

## Run it

### Online (GitHub Pages)

Open https://yahdeeez.github.io/layerlift/ in a modern browser.

Every push to `main` rebuilds and publishes the app with the workflow in
`.github/workflows/deploy.yml`. In the repository settings, **Pages** must
use **GitHub Actions** as the source.

### On your computer

```bash
npm install
npm run dev
```

Open http://localhost:3000 in a modern browser (Chrome, Edge, Firefox, Safari).

To make a production build:

```bash
npm run build
npm run preview
```

## How to use it

1. Open an image: click **Open image**, drag a file onto the page, or press
   the demo button. In **By objects** mode the demo button loads a demo
   photo; in **By colors** mode it draws a flat-color landscape.
2. Pick a split mode in **Split settings**:
   - **By colors**: use the **Color groups** and **Max layers** sliders,
     then press **Split again**.
   - **By objects**: choose an **Object model**, then press the split
     button (for example **Find subjects again** or **Split by clothes**).
     The first run with a model downloads it (about 44 MB for the subject
     model, 28 MB for clothes, 4 MB for scene). After that the model is
     cached and a split takes a few seconds.
   - **By text**: press **Find text again**. The first run downloads the
     text detector (about 5 MB). After that it is cached and a split takes
     a few seconds. In this mode the demo button draws a made-up sample
     card with text.
3. Edit the layers:
   - Click a layer in the list, then drag it on the canvas to move it.
   - Arrow keys move the selected layer by 1 px. Hold **Shift** for 10 px.
   - Click the eye icon to show or hide a layer.
   - Use **Opacity**, **Up**, **Down**, **Copy** and **Delete**.
   - Double-click a layer name to rename it.
   - Pick **Brush** or **Eraser** above the layer list to paint on the
     selected layer. Set **Size** (1–80 px) and, for the brush, a **Color**.
     The eraser makes pixels transparent, so lower layers and the
     checkerboard show through.
   - **Undo** and **Redo** are in the top bar. Shortcuts: **Ctrl+Z**
     (undo), **Ctrl+Shift+Z** or **Ctrl+Y** (redo). On macOS use **Cmd**.
4. Export with **Export PSD**, **Export PNG** or **Export layers** (ZIP).

## How color mode works

The code is in `src/segment.js`.

1. **Color clustering (k-means).** Every pixel is put in one of `k` color
   groups (`Color groups` slider, 2–8). k-means starts with spread-out
   centers (farthest-point sampling), then repeats: assign pixels to the
   nearest center, move each center to the average color of its pixels.
   The app uses a fast weighted RGB distance ("redmean") instead of full
   Lab conversion so it stays quick in plain JavaScript.
2. **Speckle cleanup.** A 3×3 majority filter runs twice. Each pixel takes
   the most common label among its 8 neighbors. This removes isolated
   pixels caused by photo noise or anti-aliased edges.
3. **Connected regions.** Pixels with the same label that touch
   (8-connectivity) form one region. Disconnected parts of the same color
   become separate layers — for example the sun and the yellow door in the
   demo picture end up on different layers.
4. **Merging.** Regions smaller than a minimum area are merged into the
   neighbor with the longest shared border. If there are still more than
   `Max layers` regions, the smallest ones are merged in the same way until
   the count fits. Transparent pixels in PNGs are kept as transparency,
   not as a layer.
5. **Layers.** Each final region is cropped to its bounding box and drawn
   with the original pixel colors (not the cluster color), so all layers
   stacked in place look exactly like the input. Layers are sorted with
   the largest region at the bottom.

## How object mode works

The code is in `src/objectWorker.js` (model runner), `src/objects.js`
(subject mask to layers) and the class-layer builder in `src/main.js`.

Three models are available. All run through
[Transformers.js](https://huggingface.co/docs/transformers.js) (v4) with
ONNX Runtime Web on WebAssembly, using the 8-bit quantized files:

| Model key | Task | Model | File size | Output |
| --- | --- | --- | --- | --- |
| `subject` | background removal | [`onnx-community/ormbg-ONNX`](https://huggingface.co/onnx-community/ormbg-ONNX) | ~44 MB | one soft alpha matte |
| `clothes` | image segmentation | [`Xenova/segformer_b2_clothes`](https://huggingface.co/Xenova/segformer_b2_clothes) | ~28 MB | 18 class masks (hair, face, upper clothes, pants, dress, shoes, bag, …) |
| `scene` | image segmentation | [`Xenova/segformer-b0-finetuned-ade-512-512`](https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512) | ~4 MB | 150 ADE20K class masks (sky, mountain, ground, building, tree, person, …) |

- **No account, no upload.** The image is processed on your device. The
  only network requests in object mode are the model files from Hugging
  Face (and the ONNX Runtime WebAssembly files).
- **Worker:** the models run in a Web Worker, so the page stays responsive
  and the busy overlay shows download progress and the current step.
- **Caching:** two layers keep models between visits:
  1. Transformers.js stores model files in its own browser Cache API
     bucket (`transformers-cache`).
  2. A service worker (`public/sw.js`) stores the same model files and the
     ONNX Runtime WebAssembly files in the cache `layerlift-models-v1`.
     When the app asks for a model file, the service worker answers from
     this cache first. It does not cache your images or the app code.

  So a model is downloaded once and then reused after a reload or a
  browser restart, until the site data (cookies and site data) is cleared.

### Main subject + background

1. The worker feeds the image to the model and gets a soft **matte**
   (0 = background, 255 = subject) at the model's 1024×1024 input size.
2. The main thread stretches the matte to the working image size and
   clips faint haze: values ≤ 8 become 0, values ≥ 247 become 255.
3. `src/objects.js` finds connected subject regions (mask ≥ 128,
   8-connectivity). It keeps the biggest subjects with an area of at least
   `max(250 px, 0.4% of the image)`, up to 5. Smaller or extra subjects
   fold back into the background.
4. Layers are built with soft edges split between both sides:
   - **Background** (bottom): original colors, alpha = `255 - mask`.
   - **Subject N** (above, largest first): original colors, alpha = `mask`.

   Where both layers exist, they add up to the exact source pixel, so with
   all layers visible the canvas matches the input photo (checked: mean
   error 0.002 out of 255).
5. Hide **Background** to see the cutout on transparency. Move a **Subject**
   and the background layer has a transparent hole where the subject was —
   the model cannot know what was behind it.

This model only answers "main subject or background". It does not give
class names like "person" or "car", so layers are named `Subject 1`,
`Subject 2`, and so on. Two subjects that touch each other become one
layer. If the model finds nothing clear, the image stays on one
`Background` layer and a message says so.

### Clothes and scene classes

1. The segmentation model returns one mask per class it knows. Each mask
   is scaled to the working image size.
2. Every pixel goes to the class with the strongest mask value (argmax).
   Every pixel of the image belongs to exactly one layer, so the stacked
   layers look like the input.
3. Classes with fewer than `max(300 px, 0.4% of the image)` pixels are
   dropped; the biggest class is always kept. The app keeps at most
   8 classes. Dropped or extra pixels go to an **Other** layer.
4. Names are cleaned: `upper-clothes` becomes **Upper clothes**,
   `left-arm` becomes **Left arm**, `sky` becomes **Sky**.
5. Each layer is cropped to its bounding box. Layers are sorted with the
   largest area at the bottom.

Class edges are hard (one pixel belongs to one layer). The subject model
keeps soft edges; the two segmentation models do not.

## How text mode works

The code is in `src/textWorker.js` (model runner and worker) and
`src/textDetect.js` (input preparation and box decoding). The app uses
[`PaddlePaddle/PP-OCRv5_mobile_det_onnx`](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx),
a DBNet text line detector (about 5 MB, Apache-2.0). Transformers.js has
no DBNet pipeline, so the worker runs `inference.onnx` directly with ONNX
Runtime Web on WebAssembly. The model is cached by the service worker in
`layerlift-models-v1`.

1. **Input.** The image is scaled so the long side is at most 960 px, both
   sides are rounded to multiples of 32, and pixels are made BGR,
   ImageNet-normalised float32 values. The model returns a text
   probability map of the same size.
2. **Text regions.** Pixels with probability above 0.3 are grouped into
   connected regions. A region is kept if its mean probability is at least
   0.6 and it has at least 6 pixels on the map.
3. **Unclip.** The map marks the shrunk core of the letters. Each region
   box is grown on every side by `area × 1.5 / perimeter` (the PaddleOCR
   unclip rule) and mapped back to source pixels.
4. **Line merge.** Pieces of one line that the model split (for example
   characters of a word with a tiny gap) are joined. Boxes almost fully
   inside a bigger box are removed. Boxes are sorted top to bottom, then
   left to right, and get a 2 px margin.
5. **Layers.** Each line becomes a pixel layer named `Text line N`, cropped
   from the original pixels inside its box (the box includes a little card
   background around the letters). The bottom **Background** layer is the
   image with all line boxes cut out (transparent), so with every layer
   visible the canvas matches the input, and hiding or moving a line
   removes that strip from the card. If no line is found, the image stays
   on one `Original image` layer.

The text is pixels only. The app has no OCR (text reading) step, so layer
names are `Text line 1`, `Text line 2`, and so on. You can rename a layer
after you read the line.

## Undo and redo

The history is in `src/main.js`.

- After every change the app saves a snapshot: the layer list with each
  layer's name, position, opacity, visibility and a reference to its
  pixel canvas.
- Covered actions: move (drag or arrow keys), rename, opacity, show/hide,
  reorder, copy, delete, each brush or eraser stroke, and each new split
  (undo returns to the layers from before the split).
- Snapshots share canvas objects, so history costs little memory. A brush
  or eraser stroke first copies the layer canvas and paints on the copy;
  the old canvas stays unchanged for Undo.
- The history holds up to 40 steps. It is cleared when you open a new
  image.

## Brush and eraser

The painting code is in `src/main.js`.

- **Brush** draws round strokes in the chosen color on the selected layer.
- **Eraser** removes pixels from the selected layer (alpha becomes
  transparent), so lower layers and the checkerboard show through.
- Size is 1–80 px. A single click makes a dot.
- Painting works on the selected layer's own pixels. A stroke that goes
  outside the layer's bounding box is clipped to it.
- You must select a layer and make it visible first; a message appears if
  the layer is hidden or nothing is selected.
- One stroke (press, drag, release) is one undo step.

## Features

- Upload via file picker or drag and drop; PNG/JPEG/WebP
- Color mode: automatic color + region segmentation with tunable settings
- Object mode: three local AI models — main subject + background, clothes
  and body parts, scene classes
- Text mode: local text detection model puts each text line on its own
  named pixel layer
- Layer panel: select, show/hide, opacity, reorder, duplicate, delete, rename
- Brush and eraser on the selected layer
- Undo/redo with buttons and keyboard shortcuts (40 steps per image)
- Drag layers on the canvas; arrow-key nudging
- Export: layered PSD (for Photoshop), merged PNG, ZIP with one transparent
  PNG per layer + `preview.png` + `layers.json`
- Service worker + browser caches keep models between visits
- Color mode works offline; object mode works offline after a model is cached

## Limits (good to mention in a school presentation)

- Color mode is **color-based** segmentation, not object recognition.
  Two objects of the same color that touch stay on one layer.
- The subject model is **binary** (main subject vs background). It has no
  semantic labels and merges touching subjects.
- The clothes model only knows clothes and body-part classes (no
  "backpack" or "chair" layer); small or uncertain parts fold into
  **Other**. It works best on photos of people who fill much of the frame.
- The scene model is small (4 MB). It can be rough on fine details, and
  it mislabels simple flat drawings because it is trained on photos.
- Class layers have hard edges and at most 8 named classes plus **Other**.
- Object mode needs an internet connection the first time a model is used:
  about 44 MB (subject), 28 MB (clothes) or 4 MB (scene), plus the shared
  ONNX Runtime files. After that the service worker cache is used, unless
  the site data is cleared.
- Text mode needs an internet connection the first time it is used: about
  5 MB for the text detector, plus the shared ONNX Runtime files. After
  that the service worker cache is used, unless the site data is cleared.
- Text mode finds text boxes, not letters. It does not read the text, so
  names are `Text line 1`, `Text line 2`, … and each layer includes the
  card background inside its box. Text set at a steep angle, very small
  text or text on a busy photo background can be missed or joined.
- The text model only runs on the CPU (WebAssembly). After the model is
  cached, a split usually takes 1–5 seconds.
- Object mode runs on the CPU (WebAssembly) and takes roughly 2–15 seconds
  per image on a typical laptop after the model is cached. The page stays
  usable while it works.
- Images larger than 1600 px on the long side are scaled down for editing
  and export.
- Exported PSD layers are raster layers (pixel images), not editable text
  or vector shapes.
- Erasing or painting over a subject does not fill the hole in the layer
  below, because the model cannot know what was behind it.

## Files

| Path | What it does |
| --- | --- |
| `index.html` | Page structure: top bar, canvas stage, sidebar, mode switch, tools, toasts |
| `src/style.css` | Dark editor style and responsive layout |
| `src/segment.js` | Color clustering + region merging algorithm |
| `src/objects.js` | Subject mask to layer regions: connected subjects, size limits |
| `src/objectWorker.js` | Runs the three object models in a Web Worker |
| `src/textWorker.js` | Runs the text detection model in a Web Worker |
| `src/textDetect.js` | Text mode input preparation and DBNet box decoding |
| `src/main.js` | UI state, layer editing, undo/redo, brush and eraser, canvas drawing, class layers, text layers |
| `src/export.js` | PSD, PNG and ZIP export |
| `public/sw.js` | Service worker: caches model files and ONNX Runtime WASM files |
| `public/demo-photo.jpg` | Demo photo for object mode (Pexels photo 5965592, free to use) |

## Ideas to extend

- Add one more model key to `src/objectWorker.js` and `OBJECT_MODEL_INFO`
  in `src/main.js` (for example a pet or car parts model).
- Add a text recognition (OCR) model after text detection to name each
  layer with its words, or to make a searchable copy of the text.
- Import an existing PSD and keep editing its layers
- Save the layer project in the browser (IndexedDB) so a reload keeps your edits
- Brush hardness / soft edge and a "fill" tool
