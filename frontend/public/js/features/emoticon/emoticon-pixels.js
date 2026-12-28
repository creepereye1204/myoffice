import { makeCanvas } from '../image-editor/image-formats.js';

export function alphaBounds({ width, height, data }) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function smoothAlpha(ctx) {
  const { width, height } = ctx.canvas;
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  const weights = [1, 2, 1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      // Transparent pixels carry no reliable RGB. Keep them transparent.
      if (!alpha[index]) continue;
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          sum += alpha[index + dy * width + dx] * weights[dy + 1] * weights[dx + 1];
        }
      }
      const value = Math.max(0, Math.min(1, (sum / (255 * 16) - 0.15) / 0.70));
      data[index * 4 + 3] = Math.round(255 * value * value * (3 - 2 * value));
    }
  }
  ctx.putImageData(image, 0, 0);
}

export function stickerOutline(source, bounds, radius, color) {
  const width = bounds.width + 2 * radius;
  const height = bounds.height + 2 * radius;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const horizontal = new Uint8Array(width * height);
  // Record how far the nearest non-transparent pixel is in each row, capped beyond the radius.
  for (let y = 0; y < height; y++) {
    const sy = y + bounds.y - radius;
    let distance = radius + 1;
    for (let x = 0; x < width; x++) {
      const sx = x + bounds.x - radius;
      const inside = sx >= 0 && sx < source.width && sy >= 0 && sy < source.height;
      const alpha = inside ? source.data[(sy * source.width + sx) * 4 + 3] : 0;
      distance = alpha > 0 ? 0 : Math.min(radius + 1, distance + 1);
      horizontal[y * width + x] = distance;
    }
    distance = radius + 1;
    for (let x = width - 1; x >= 0; x--) {
      const index = y * width + x;
      distance = Math.min(horizontal[index], distance + 1);
      horizontal[index] = distance;
    }
  }
  const mask = ctx.createImageData(width, height);
  const reach = Array.from({ length: radius + 1 }, (_, dy) => Math.sqrt(radius * radius - dy * dy));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let dy = Math.max(-radius, -y); dy <= Math.min(radius, height - 1 - y); dy++) {
        if (horizontal[(y + dy) * width + x] > reach[Math.abs(dy)]) continue;
        mask.data[(y * width + x) * 4 + 3] = 255;
        break;
      }
    }
  }
  ctx.putImageData(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}
