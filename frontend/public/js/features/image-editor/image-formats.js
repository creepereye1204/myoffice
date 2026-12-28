export const GIF_MIME = 'image/gif';
export const PSD_MIME = 'image/vnd.adobe.photoshop';

export function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export async function readPhotoshop(blob, editable) {
  const { readPsd, getCompositeCanvas, getLayerCanvas } = await import('/vendor/ag-psd/ag-psd.mjs');
  try {
    const psd = readPsd(await blob.arrayBuffer(), {
      skipThumbnail: true, skipLayerImageData: !editable, totalMemoryLimit: 256 * 1024 * 1024,
    });
    function unpack(children, visible = true, opacity = 1) {
      return children.flatMap((child) => {
        const shown = visible && !child.hidden;
        const alpha = opacity * (child.opacity ?? 1);
        if (child.children) return unpack(child.children, shown, alpha);
        return [{
          canvas: child.canvas || getLayerCanvas(child),
          name: child.name || '레이어', x: child.left ?? 0, y: child.top ?? 0,
          opacity: alpha * 100, visible: shown,
        }];
      });
    }
    const layers = editable ? unpack(psd.children || []) : [];
    if (layers.some(({ canvas }) => canvas?.width && canvas.height)) {
      for (const layer of layers) {
        if (!layer.canvas?.width || !layer.canvas.height) layer.canvas = makeCanvas(1, 1);
      }
    } else {
      const canvas = psd.canvas || getCompositeCanvas(psd);
      if (!canvas) throw new Error();
      return { width: psd.width, height: psd.height, layers: [{ canvas }] };
    }
    return { width: psd.width, height: psd.height, layers };
  } catch {
    throw new Error('PSD 이미지를 불러오지 못했습니다');
  }
}

export async function writePhotoshop(canvas, children) {
  const { writePsd } = await import('/vendor/ag-psd/ag-psd.mjs');
  try {
    const { width, height } = canvas;
    return new Blob([writePsd({ width, height, canvas, children }, {
      psb: width > 30000 || height > 30000,
    })], { type: PSD_MIME });
  } catch {
    throw new Error('PSD 이미지를 저장하지 못했습니다');
  }
}

export async function readGif(blob) {
  const { parseGIF, decompressFrames } = await import('/vendor/gif/gifuct.mjs');
  try {
    const gif = parseGIF(await blob.arrayBuffer());
    const { width, height, backgroundColorIndex } = gif.lsd;
    const imageFrames = gif.frames.filter(({ image }) => image);
    if (!width || !height || !imageFrames.length || width * height * imageFrames.length > 64 * 1024 * 1024 ||
        imageFrames.some(({ image: { descriptor } }) => descriptor.width * descriptor.height > width * height)) {
      throw new Error();
    }
    const frames = decompressFrames(gif, true);
    const screen = makeCanvas(width, height);
    const ctx = screen.getContext('2d');
    const background = gif.gct?.[backgroundColorIndex];
    if (background) ctx.fillStyle = `rgb(${background.join(',')})`;
    if (background && frames[0].transparentIndex === undefined) ctx.fillRect(0, 0, width, height);
    const layers = frames.map(({ dims, patch, disposalType, transparentIndex }, index) => {
      const { left, top, width: w, height: h } = dims;
      const previous = disposalType === 3 ? ctx.getImageData(0, 0, width, height) : null;
      const tile = makeCanvas(w, h);
      tile.getContext('2d').putImageData(new ImageData(patch, w, h), 0, 0);
      ctx.drawImage(tile, left, top);
      const canvas = makeCanvas(width, height);
      canvas.getContext('2d').drawImage(screen, 0, 0);
      if (disposalType === 2) {
        ctx.clearRect(left, top, w, h);
        if (background && transparentIndex === undefined) ctx.fillRect(left, top, w, h);
      } else if (previous) {
        ctx.putImageData(previous, 0, 0);
      }
      const delay = (imageFrames[index].gce?.delay ?? 10) * 10;
      return { canvas, name: `프레임 ${index + 1} (${delay}ms)`, visible: index === 0 };
    });
    return { width, height, layers };
  } catch {
    throw new Error('GIF 프레임을 불러오지 못했습니다');
  }
}

let gifScript;
function gifEncoder() {
  gifScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/gif/gif.js';
    script.onload = () => resolve(window.GIF);
    script.onerror = () => {
      script.remove();
      gifScript = undefined;
      reject(new Error('GIF 인코더를 불러오지 못했습니다'));
    };
    document.head.appendChild(script);
  });
  return gifScript;
}

export async function writeGif(width, height, layers, renderFrame) {
  const GIF = await gifEncoder();
  // The bundled worker uses -1 to derive transparency from canvas alpha.
  const encoder = new GIF({ width, height, workers: 2, transparent: -1, workerScript: '/vendor/gif/gif.worker.js' });
  for (const layer of layers) {
    const pixels = renderFrame(layer).getImageData(0, 0, width, height);
    const delay = Math.min(Number(layer.name.match(/\((\d+)\s*ms\)$/)?.[1] ?? 100), 655350);
    // gif.js replaces falsy delays with its default.
    encoder.addFrame(pixels, { delay: String(delay) });
  }
  return new Promise((resolve, reject) => {
    function finish(callback, value) {
      for (const worker of [...encoder.freeWorkers, ...encoder.activeWorkers]) worker.terminate();
      callback(value);
    }
    const fail = () => finish(reject, new Error('GIF 이미지를 저장하지 못했습니다'));
    encoder.on('finished', (blob) => finish(resolve, blob));
    try {
      encoder.render();
      for (const worker of encoder.activeWorkers) {
        worker.addEventListener('error', (event) => { event.preventDefault(); fail(); }, { once: true });
        worker.addEventListener('messageerror', fail, { once: true });
      }
    } catch {
      fail();
    }
  });
}

// Canvas PNG encoders may write 96dpi. Replace pHYs (or insert it after IHDR).
export async function withPngDpi(blob, dpi) {
  const bytes = await blob.arrayBuffer();
  const png = new DataView(bytes);
  const chunk = new DataView(new ArrayBuffer(21));
  chunk.setUint32(0, 9);
  chunk.setUint32(4, 0x70485973); // pHYs
  const pixelsPerMeter = Math.round(dpi / 0.0254);
  chunk.setUint32(8, pixelsPerMeter);
  chunk.setUint32(12, pixelsPerMeter);
  chunk.setUint8(16, 1);
  let crc = 0xffffffff;
  for (let i = 4; i < 17; i++) {
    crc ^= chunk.getUint8(i);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.setUint32(17, crc ^ 0xffffffff);

  for (let offset = 8; offset + 12 <= png.byteLength;) {
    const size = png.getUint32(offset);
    const type = png.getUint32(offset + 4);
    const end = offset + size + 12;
    if (type === 0x70485973 && end <= png.byteLength) {
      return new Blob([blob.slice(0, offset), chunk.buffer, blob.slice(end)], { type: blob.type });
    }
    if (type === 0x49444154) break; // IDAT
    offset = end;
  }
  const afterHeader = 33;
  return new Blob([blob.slice(0, afterHeader), chunk.buffer, blob.slice(afterHeader)], { type: blob.type });
}
