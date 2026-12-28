import { alphaBounds, smoothAlpha, stickerOutline } from '../emoticon/emoticon-pixels.js';
import { koreanize, EMOTICON_SPEC, emoticonText } from './minipaint-ko.js';
import { GIF_MIME, PSD_MIME, makeCanvas, readGif, readPhotoshop, writeGif, writePhotoshop, withPngDpi } from './image-formats.js';

function encodeCanvas(canvas, mime, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob?.type === mime) resolve(blob);
      else reject(new Error('이 브라우저에서 해당 이미지 형식으로 저장할 수 없습니다'));
    }, mime, quality);
  });
}

async function loadImage(blob) {
  const image = new Image();
  image.alt = '';
  const url = URL.createObjectURL(blob);
  image.src = url;
  try {
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function dragRectangle(win, layers) {
  const doc = win.document;
  const overlay = doc.createElement('div');
  overlay.id = 'rhwp-image-selection';
  overlay.tabIndex = 0;
  overlay.setAttribute('aria-label', '가릴 영역을 드래그하세요. 취소하려면 Esc 키를 누르세요.');
  overlay.style.cssText = 'position:absolute;inset:0;z-index:3;touch-action:none;cursor:crosshair';
  const outline = doc.createElement('div');
  outline.style.cssText = 'position:absolute;border:1px dashed white;box-shadow:0 0 0 1px black;pointer-events:none';
  outline.hidden = true;
  overlay.append(outline);
  doc.querySelector('#canvas_wrapper').append(overlay);
  overlay.focus();
  return new Promise((resolve) => {
    let start;
    const events = new win.AbortController();
    const options = { signal: events.signal };
    const finish = (rect) => {
      events.abort();
      overlay.remove();
      resolve(rect);
    };
    const point = ({ clientX, clientY }) => {
      const canvas = doc.querySelector('#canvas_minipaint');
      const box = canvas.getBoundingClientRect();
      return {
        x: Math.min(canvas.width, Math.max(0, clientX - box.left - canvas.clientLeft)),
        y: Math.min(canvas.height, Math.max(0, clientY - box.top - canvas.clientTop)),
      };
    };
    overlay.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      start = point(event);
      overlay.setPointerCapture(event.pointerId);
    });
    overlay.addEventListener('pointermove', (event) => {
      if (!start || !event.isPrimary) return;
      const { x, y } = point(event);
      outline.hidden = false;
      outline.style.left = `${Math.min(x, start.x)}px`;
      outline.style.top = `${Math.min(y, start.y)}px`;
      outline.style.width = `${Math.abs(x - start.x)}px`;
      outline.style.height = `${Math.abs(y - start.y)}px`;
    });
    overlay.addEventListener('pointerup', (event) => {
      if (!start || !event.isPrimary) return;
      const end = point(event);
      if (start.x === end.x || start.y === end.y) {
        start = undefined;
        outline.hidden = true;
        return;
      }
      const a = layers.get_world_coords(start.x, start.y);
      const b = layers.get_world_coords(end.x, end.y);
      finish({ x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y });
    });
    overlay.addEventListener('pointercancel', () => finish(null));
    for (const event of ['mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend']) {
      overlay.addEventListener(event, (e) => e.stopPropagation());
    }
    const cancel = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(null);
    };
    win.addEventListener('keydown', cancel, { ...options, capture: true });
    window.addEventListener('keydown', cancel, { ...options, capture: true });
    win.addEventListener('pagehide', () => finish(null), { ...options, once: true });
  });
}

export async function openImageEditor(blob, name, surface, editable, onSaveKey) {
  const isPsd = /\.psd$/i.test(name);
  const isGif = /\.gif$/i.test(name);
  let source;
  if (isPsd) {
    source = await readPhotoshop(blob, editable);
    if (!editable) {
      const [{ canvas }] = source.layers;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', name);
      surface.replaceChildren(canvas);
      return null;
    }
  } else if (isGif && editable) {
    source = await readGif(blob);
  } else {
    const image = await loadImage(blob);
    if (!editable && blob.type !== 'image/svg+xml') {
      image.alt = name;
      surface.replaceChildren(image);
      return null;
    }
    source = { width: image.naturalWidth, height: image.naturalHeight };
    // Decode SVG only in an image context and pass raster pixels to miniPaint.
    if (blob.type === 'image/svg+xml' || blob.type === 'image/webp') {
      const canvas = makeCanvas(source.width, source.height);
      canvas.getContext('2d').drawImage(image, 0, 0);
      if (!editable) {
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', name);
        surface.replaceChildren(canvas);
        return null;
      }
      blob = await encodeCanvas(canvas, 'image/png');
    }
  }

  const frame = document.createElement('iframe');
  frame.src = '/vendor/minipaint/index.html?lang=ko';
  frame.title = '이미지 편집기';
  await new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
    surface.replaceChildren(frame);
  });
  const win = frame.contentWindow;
  koreanize(win.document);
  const layers = win.Layers;
  if (!layers) throw new Error('miniPaint를 불러오지 못했습니다');
  win.addEventListener('keydown', onSaveKey, true);
  const config = win.AppConfig;
  const emptyLayer = structuredClone(config.layer);
  const { width, height } = source;
  layers.Base_gui.set_size(width, height);

  async function insert(raster, w, h, properties) {
    // miniPaint clones image elements for some operations. Retain the URL for undo
    // and other operations until the iframe navigates away.
    const url = win.URL.createObjectURL(raster);
    const result = await layers.insert({
      type: 'image', data: url, width: w, height: h, width_original: w, height_original: h,
      ...properties,
    }, false);
    if (result.status !== 'completed') {
      win.URL.revokeObjectURL(url);
      throw new Error('이미지 레이어를 만들지 못했습니다');
    }
  }

  async function insertCanvas(canvas, properties) {
    await insert(await encodeCanvas(canvas, 'image/png'), canvas.width, canvas.height, properties);
  }

  const rasterName = name.replace(/\.svg$/i, '.png');
  if (source.layers) {
    for (const { canvas, name = rasterName, ...properties } of source.layers) {
      await insertCanvas(canvas, { name, ...properties });
    }
    if (isGif && source.layers.length > 1) await layers.select(layers.get_layers()[0].id);
  } else {
    await insert(blob, width, height, { name: rasterName });
  }
  layers.render();

  function orderedLayers() {
    return layers.get_sorted_layers().reverse().filter(({ type }) => type);
  }

  function flatten() {
    const size = layers.get_dimensions();
    const canvas = makeCanvas(size.width, size.height);
    const ctx = canvas.getContext('2d');
    layers.convert_layers_to_canvas(ctx);
    ctx.restore();
    return canvas;
  }

  function renderPsdLayer(layer) {
    const { x, y, width, height, rotate, filters } = layer;
    const angle = (rotate || 0) * Math.PI / 180;
    const w = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle));
    const h = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
    let left = Math.floor(x + (width - w) / 2);
    let top = Math.floor(y + (height - h) / 2);
    let right = Math.ceil(x + (width + w) / 2);
    let bottom = Math.ceil(y + (height + h) / 2);
    if (filters.length) {
      const size = layers.get_dimensions();
      left = Math.min(left, 0);
      top = Math.min(top, 0);
      right = Math.max(right, size.width);
      bottom = Math.max(bottom, size.height);
    }
    const canvas = makeCanvas(Math.max(1, right - left), Math.max(1, bottom - top));
    const ctx = canvas.getContext('2d');
    ctx.translate(-left, -top);
    layers.render_object(ctx, { ...layer, visible: true });
    return { name: layer.name, left, top, opacity: layer.opacity / 100, hidden: !layer.visible, canvas };
  }

  function frameContext(layer, { width, height }) {
    const ctx = makeCanvas(width, height).getContext('2d');
    ctx.globalAlpha = layer.opacity / 100;
    layers.render_object(ctx, { ...layer, visible: true });
    return ctx;
  }

  function hasTransparentPixels(ctx) {
    const { width, height } = ctx.canvas;
    return ctx.getImageData(0, 0, width, height).data.some((value, index) => index % 4 === 3 && value === 0);
  }

  async function prepareEmoticon(key, sizeIndex, animated, delay) {
    const spec = EMOTICON_SPEC.presets[key];
    const [width, height] = spec.sizes[sizeIndex];
    const size = layers.get_dimensions();
    const matches = size.width === width && size.height === height;
    const frames = animated ? orderedLayers().filter(({ visible }) => visible) : [];
    const checks = [{
      pass: matches || spec.fit,
      text: matches || spec.fit ? emoticonText.size(width, height, !matches) : emoticonText.wrongSize(size, width, height),
    }];
    if (animated) {
      const frameCountOk = frames.length >= 2 && frames.length <= spec.maxFrames;
      checks.push({ pass: frameCountOk, text: emoticonText.frames(frames.length, spec.maxFrames) });
      if (!frameCountOk) return { checks };
    }
    if (!matches && !spec.fit) return { checks };

    let blob;
    let transparent;
    if (animated) {
      const { muxAnimatedWebp } = await import('./animated-webp.js');
      const images = [];
      let transparentFrames = 0;
      for (const layer of frames) {
        const ctx = frameContext(layer, size);
        if (hasTransparentPixels(ctx)) transparentFrames++;
        images.push(await encodeCanvas(ctx.canvas, 'image/webp', spec.webpQuality ? spec.webpQuality / 100 : undefined));
      }
      transparent = transparentFrames === frames.length;
      blob = await muxAnimatedWebp(width, height, images, delay, EMOTICON_SPEC.dpi);
    } else {
      let canvas = flatten();
      if (!matches) {
        const icon = makeCanvas(width, height);
        const scale = Math.min(width / canvas.width, height / canvas.height);
        const w = canvas.width * scale;
        const h = canvas.height * scale;
        icon.getContext('2d').drawImage(canvas, (width - w) / 2, (height - h) / 2, w, h);
        canvas = icon;
      }
      transparent = hasTransparentPixels(canvas.getContext('2d'));
      blob = await withPngDpi(await encodeCanvas(canvas, 'image/png'), EMOTICON_SPEC.dpi);
    }
    checks.push(
      { pass: transparent, text: transparent ? emoticonText.transparent : emoticonText.opaque },
      { pass: blob.size <= spec.maxBytes, text: emoticonText.bytes(blob.size, spec.maxBytes) },
    );
    return { checks, blob };
  }

  async function encode(mime, minimumFrames = 1) {
    if (mime === GIF_MIME) {
      const frames = orderedLayers();
      if (frames.length < minimumFrames) {
        throw new Error(minimumFrames > 1 ? 'GIF로 내보내려면 레이어가 두 개 이상 필요합니다' : '저장할 레이어가 없습니다');
      }
      const size = layers.get_dimensions();
      return writeGif(size.width, size.height, frames, (layer) => frameContext(layer, size));
    }
    const canvas = flatten();
    if (mime === PSD_MIME) return writePhotoshop(canvas, orderedLayers().map(renderPsdLayer));
    if (mime === 'image/jpeg') {
      const ctx = canvas.getContext('2d');
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    return encodeCanvas(canvas, mime);
  }

  async function removeBackground(onProcessing) {
    frame.inert = true;
    try {
      const { applyBackgroundMask } = await import('../background-remove/bg-remove.js');
      const originals = layers.get_layers().filter((layer) => layer.visible && layer.type);
      const canvas = flatten();
      await applyBackgroundMask(canvas, onProcessing);
      await insertCanvas(canvas, { name: '배경 제거' });
      for (const layer of originals) await layers.toggle_visibility(layer.id);
      layers.render();
    } finally {
      frame.inert = false;
    }
  }

  const tools = layers.Base_gui.GUI_tools;
  function selection() {
    const rect = win.AppConfig.TOOL.name === 'selection' ? tools.tools_modules.selection.object.selection : null;
    return rect?.width && rect.height ? rect : null;
  }

  function bounds(canvas, rect) {
    if (!rect) return { x: 0, y: 0, w: canvas.width, h: canvas.height };
    const x = Math.max(0, Math.floor(Math.min(rect.x, rect.x + rect.width)));
    const y = Math.max(0, Math.floor(Math.min(rect.y, rect.y + rect.height)));
    const w = Math.min(canvas.width, Math.ceil(Math.max(rect.x, rect.x + rect.width))) - x;
    const h = Math.min(canvas.height, Math.ceil(Math.max(rect.y, rect.y + rect.height))) - y;
    return { x, y, w, h };
  }

  async function ocrImage() {
    const canvas = flatten();
    const { x, y, w, h } = bounds(canvas, selection());
    if (w <= 0 || h <= 0) throw new Error('이미지 안에서 인식할 영역을 선택하세요');
    const result = makeCanvas(w, h);
    const ctx = result.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    return encodeCanvas(result, 'image/png');
  }

  async function obscure({ mode, amount }, onDrag) {
    let rect = selection();
    if (!rect) {
      onDrag();
      rect = await dragRectangle(win, layers);
      if (!rect) return false;
    }
    const canvas = flatten();
    const { x, y, w, h } = bounds(canvas, rect);
    if (w <= 0 || h <= 0) throw new Error('이미지 안에서 가릴 영역을 선택하세요');

    const result = makeCanvas(w, h);
    const ctx = result.getContext('2d');
    // Cover the original even where its pixels were partly transparent.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    if (mode === 'blur') {
      ctx.filter = `blur(${amount}px)`;
      ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    } else {
      const small = makeCanvas(Math.ceil(w / amount), Math.ceil(h / amount));
      small.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, small.width, small.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, small.width * amount, small.height * amount);
    }
    await insertCanvas(result, { name: '모자이크', x, y });
    layers.render();
    return true;
  }

  async function record(description, apply, undo, options) {
    const refresh = (change) => () => {
      change();
      config.need_render = true;
      layers.refresh_gui();
      layers.render();
    };
    const result = await win.State.do_action({
      action_id: 'rhwp_emoticon',
      action_description: description,
      do: refresh(apply),
      undo: refresh(undo),
      free() {},
    }, options);
    if (result.status !== 'completed') throw result.reason;
  }

  let strength = 0;
  let guidePadding = 0;

  // miniPaint already draws the brush with round caps and joins. Adjust its samples
  // before they enter the native stroke history, including pressure-sensitive strokes.
  const brush = tools.tools_modules.brush.object;
  const moveBrush = brush.mousemove_action;
  brush.mousemove_action = function (event, index) {
    const points = config.layer?.data?.[index];
    const previous = Array.isArray(points) ? points.at(-1) : null;
    if (!strength || !Array.isArray(previous)) return moveBrush.call(this, event, index);
    const coordinates = this.get_mouse_coordinates_from_event;
    this.get_mouse_coordinates_from_event = (sample) => {
      const point = coordinates.call(this, sample);
      const weight = strength * 0.0085;
      return {
        x: point.x * (1 - weight) + (previous[0] + config.layer.x) * weight,
        y: point.y * (1 - weight) + (previous[1] + config.layer.y) * weight,
      };
    };
    try {
      return moveBrush.call(this, event, index);
    } finally {
      this.get_mouse_coordinates_from_event = coordinates;
    }
  };

  function stabilizeBrush(amount) {
    const before = strength;
    if (before === amount) return;
    return record(emoticonText.stabilize, () => { strength = amount; }, () => { strength = before; });
  }

  function currentLayer() {
    const layer = config.layer;
    if (!layer?.type || !layer.visible) throw new Error(emoticonText.selectLayer);
    return layer;
  }

  async function replaceVisible(canvas, properties, originals) {
    await insertCanvas(canvas, properties);
    await record(properties.name,
      () => originals.forEach((layer) => { layer.visible = false; }),
      () => originals.forEach((layer) => { layer.visible = true; }),
      { merge_with_history: 'insert_layer' });
  }

  async function refineEdges() {
    const layer = currentLayer();
    const { canvas, left: x, top: y } = renderPsdLayer(layer);
    const upper = orderedLayers().find(({ order }) => order > layer.order);
    smoothAlpha(canvas.getContext('2d'));
    await replaceVisible(canvas, {
      name: emoticonText.refine, x, y, opacity: layer.opacity, composition: layer.composition,
      order: upper ? (upper.order + layer.order) / 2 : layer.order + 0.5,
    }, [layer]);
  }

  async function outlineSticker(radius, color) {
    const layer = currentLayer();
    const ctx = frameContext(layer, layers.get_dimensions());
    const source = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
    const box = alphaBounds(source);
    if (!box) throw new Error(emoticonText.empty);
    const result = stickerOutline(source, box, radius, color);
    const lower = orderedLayers().findLast(({ order }) => order < layer.order);
    await insertCanvas(result, {
      name: emoticonText.outline, x: box.x - radius, y: box.y - radius,
      order: lower ? (lower.order + layer.order) / 2 : layer.order - 0.5,
    });
  }

  async function centerEmoticon(padding) {
    const canvas = flatten();
    const ctx = canvas.getContext('2d');
    const box = alphaBounds(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (!box) throw new Error(emoticonText.empty);
    const scale = Math.min(1, (canvas.width - 2 * padding) / box.width, (canvas.height - 2 * padding) / box.height);
    if (scale <= 0) throw new Error(emoticonText.paddingTooLarge);
    const width = Math.max(1, Math.floor(box.width * scale));
    const height = Math.max(1, Math.floor(box.height * scale));
    const x = Math.floor((canvas.width - width) / 2);
    const y = Math.floor((canvas.height - height) / 2);
    const visible = orderedLayers().filter(({ visible }) => visible);
    if (visible.length < 2) {
      const centered = makeCanvas(width, height);
      centered.getContext('2d').drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, width, height);
      await replaceVisible(centered, { name: emoticonText.center, x, y }, visible);
      return;
    }
    // 레이어가 여러 개면 애니메이션 프레임일 수 있으므로 합치지 않고, 모든 레이어에 같은 자르기·배율·위치를 적용한다.
    const size = { width: canvas.width, height: canvas.height };
    for (const layer of visible) {
      const frame = frameContext(layer, size).canvas;
      const centered = makeCanvas(width, height);
      centered.getContext('2d').drawImage(frame, box.x, box.y, box.width, box.height, 0, 0, width, height);
      await insertCanvas(centered, { name: layer.name, x, y, order: layer.order + 0.001 });
    }
    await record(emoticonText.center,
      () => visible.forEach((layer) => { layer.visible = false; }),
      () => visible.forEach((layer) => { layer.visible = true; }),
      { merge_with_history: 'insert_layer' });
  }

  const guide = win.document.createElement('div');
  guide.id = 'rhwp-emoticon-guide';
  guide.setAttribute('aria-hidden', 'true');
  guide.hidden = true;
  guide.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2';
  const guideOuter = win.document.createElement('div');
  const guideInner = win.document.createElement('div');
  guideOuter.style.cssText = 'position:absolute;border:1px solid #008a9a;box-shadow:inset 0 0 0 1px white;box-sizing:border-box';
  guideInner.style.cssText = 'position:absolute;border:1px dashed #008a9a;box-sizing:border-box';
  guideOuter.append(guideInner);
  guide.append(guideOuter);
  win.document.querySelector('#canvas_wrapper').append(guide);
  let guideFrame;
  let guideGeometry;
  function drawGuide() {
    const { width, height } = layers.get_dimensions();
    const origin = layers.get_world_coords(0, 0);
    const zoom = config.ZOOM;
    const geometry = [width, height, origin.x, origin.y, zoom, guidePadding].join(':');
    if (geometry !== guideGeometry) {
      guideGeometry = geometry;
      guideOuter.style.left = `${-origin.x * zoom}px`;
      guideOuter.style.top = `${-origin.y * zoom}px`;
      guideOuter.style.width = `${width * zoom}px`;
      guideOuter.style.height = `${height * zoom}px`;
      guideInner.style.inset = `${Math.max(0, guidePadding * zoom - 1)}px`;
      guideInner.hidden = guidePadding * 2 >= Math.min(width, height);
    }
    guideFrame = win.requestAnimationFrame(drawGuide);
  }

  function toggleEmoticonGuide(padding) {
    const before = guidePadding;
    const after = before === padding ? 0 : padding;
    function apply(amount) {
      guidePadding = amount;
      guide.hidden = !amount;
      win.cancelAnimationFrame(guideFrame);
      if (amount) drawGuide();
    }
    return record(emoticonText.guide, () => apply(after), () => apply(before));
  }

  function previewEmoticon() {
    return isGif && orderedLayers().length > 1 ? encode(GIF_MIME) : encode('image/png');
  }

  let emoticonCanvas = false;

  function newEmoticonCanvas(key, sizeIndex) {
    const [width, height] = EMOTICON_SPEC.presets[key].sizes[sizeIndex];
    const previous = {
      layers: config.layers, layer: config.layer, ...layers.get_dimensions(),
      transparency: config.TRANSPARENCY, zoom: config.ZOOM, emoticonCanvas,
    };
    const blank = structuredClone(emptyLayer);
    const preview = layers.Base_gui.GUI_preview;
    function restore(state) {
      emoticonCanvas = state.emoticonCanvas;
      config.layers = state.layers;
      config.layer = state.layer;
      config.TRANSPARENCY = state.transparency;
      layers.Base_gui.set_size(state.width, state.height);
      if (state.zoom === undefined) {
        preview.zoom(100);
        preview.zoom_auto(true);
      } else {
        preview.zoom(state.zoom * 100);
      }
    }
    return record(emoticonText.newCanvas,
      () => restore({ layers: [blank], layer: blank, width, height, transparency: true, emoticonCanvas: true }),
      () => restore(previous));
  }

  // miniPaint 자체 나가기 확인은 minipaint-leave.js가 막는다. 마지막 저장 이후 편집 기록이 바뀐 경우에만 확인한다.
  const history = win.State;
  const revision = () => history.action_history[history.action_history_index - 1] ?? null;
  let savedRevision = revision();
  if (editable) {
    win.rhwpLeaveGuard = true;
    win.addEventListener('beforeunload', (event) => {
      if (revision() === savedRevision) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }

  return {
    revision, markSaved: (value) => { savedRevision = value; },
    encode, removeBackground, obscure, ocrImage, newEmoticonCanvas, prepareEmoticon,
    stabilizeBrush, refineEdges, outlineSticker, centerEmoticon, toggleEmoticonGuide, previewEmoticon,
    emoticonToolSettings: () => ({ strength, guidePadding }),
    isEmoticonCanvas: () => emoticonCanvas,
    canAnimate: () => orderedLayers().length > 1,
    showAnimation: () => tools.activate_tool('animation'),
  };
}
