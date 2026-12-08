function encodeCanvas(canvas, mime) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob?.type === mime) resolve(blob);
      else reject(new Error('이 브라우저에서 해당 이미지 형식으로 저장할 수 없습니다'));
    }, mime, 0.92);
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

export async function openImageEditor(blob, name, surface, editable, onSaveKey) {
  // SVG is only decoded in an image context. Pass raster pixels to miniPaint.
  const image = await loadImage(blob);
  const rasterize = blob.type === 'image/svg+xml' ||
    (editable && ['image/gif', 'image/webp'].includes(blob.type));
  if (rasterize) {
    const raster = document.createElement('canvas');
    raster.width = image.naturalWidth;
    raster.height = image.naturalHeight;
    raster.getContext('2d').drawImage(image, 0, 0);
    blob = await encodeCanvas(raster, 'image/png');
    if (!editable) {
      raster.setAttribute('role', 'img');
      raster.setAttribute('aria-label', name);
      surface.replaceChildren(raster);
      return null;
    }
  }
  if (!editable) {
    image.alt = name;
    surface.replaceChildren(image);
    return null;
  }

  const frame = document.createElement('iframe');
  frame.src = '/vendor/minipaint/index.html';
  frame.title = '이미지 편집기';
  await new Promise((resolve) => {
    frame.addEventListener('load', resolve, { once: true });
    surface.replaceChildren(frame);
  });
  const win = frame.contentWindow;
  const layers = win.Layers;
  if (!layers) throw new Error('miniPaint를 불러오지 못했습니다');
  win.addEventListener('keydown', onSaveKey, true);
  const { naturalWidth: width, naturalHeight: height } = image;
  layers.Base_gui.set_size(width, height);
  // miniPaint clones image elements for some layer operations. Keep this raster URL
  // available for the lifetime of the frame and release it on navigation.
  const imageUrl = win.URL.createObjectURL(blob);
  const result = await layers.insert({
    name: name.replace(/\.svg$/i, '.png'), type: 'image', data: imageUrl,
    width, height, width_original: width, height_original: height,
  }, false);
  if (result.status !== 'completed') throw new Error('이미지 레이어를 불러오지 못했습니다');
  layers.render();

  return (mime) => {
    const canvas = document.createElement('canvas');
    const size = layers.get_dimensions();
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    layers.convert_layers_to_canvas(ctx);
    if (mime === 'image/jpeg') {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    return encodeCanvas(canvas, mime);
  };
}
