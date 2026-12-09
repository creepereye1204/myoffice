// https://developers.google.com/speed/webp/docs/riff_container
const webpMime = 'image/webp';
const ascii = new TextEncoder();
const decoder = new TextDecoder();

function chunk(tag, ...parts) {
  const length = parts.reduce((sum, part) => sum + (part instanceof Blob ? part.size : part.byteLength), 0);
  const header = new Uint8Array(8);
  header.set(ascii.encode(tag));
  new DataView(header.buffer).setUint32(4, length, true);
  return new Blob([header, ...parts, new Uint8Array(length % 2)]);
}

function put24(view, offset, number) {
  view.setUint16(offset, number & 0xffff, true);
  view.setUint8(offset + 2, number >>> 16);
}

function frameChunks(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 12 || decoder.decode(bytes.subarray(0, 4)) !== 'RIFF' ||
      decoder.decode(bytes.subarray(8, 12)) !== 'WEBP' ||
      view.getUint32(4, true) + 8 !== bytes.length) {
    throw new Error('WebP 프레임을 읽지 못했습니다');
  }
  const chunks = [];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = decoder.decode(bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size + (size % 2);
    if (end > bytes.length) throw new Error('WebP 프레임을 읽지 못했습니다');
    if (tag === 'ALPH' || tag === 'VP8 ' || tag === 'VP8L') chunks.push(bytes.subarray(offset, end));
    offset = end;
  }
  if (!chunks.some((part) => decoder.decode(part.subarray(0, 4)).startsWith('VP8'))) {
    throw new Error('WebP 프레임에 이미지가 없습니다');
  }
  return chunks;
}

function dpiExif(dpi) {
  const tiff = new DataView(new ArrayBuffer(66));
  tiff.setUint16(0, 0x4949); // little-endian TIFF
  tiff.setUint16(2, 42, true);
  tiff.setUint32(4, 8, true);
  tiff.setUint16(8, 3, true);
  for (const [index, tag, type, value] of [
    [0, 0x011a, 5, 50], // XResolution, rational
    [1, 0x011b, 5, 58], // YResolution, rational
    [2, 0x0128, 3, 2],  // ResolutionUnit, inches
  ]) {
    const offset = 10 + index * 12;
    tiff.setUint16(offset, tag, true);
    tiff.setUint16(offset + 2, type, true);
    tiff.setUint32(offset + 4, 1, true);
    tiff.setUint32(offset + 8, value, true);
  }
  for (const offset of [50, 58]) {
    tiff.setUint32(offset, dpi, true);
    tiff.setUint32(offset + 4, 1, true);
  }
  return chunk('EXIF', ascii.encode('Exif\0\0'), tiff.buffer);
}

export async function muxAnimatedWebp(width, height, frames, delay, dpi) {
  const extended = new DataView(new ArrayBuffer(10));
  let flags = 0x0a; // animation and EXIF
  put24(extended, 4, width - 1);
  put24(extended, 7, height - 1);
  const animation = new DataView(new ArrayBuffer(6));
  animation.setUint16(4, 4, true);
  const chunks = [
    ascii.encode('WEBP'),
    chunk('ANIM', animation.buffer),
  ];
  for (const frame of frames) {
    const descriptor = new DataView(new ArrayBuffer(16));
    put24(descriptor, 6, width - 1);
    put24(descriptor, 9, height - 1);
    put24(descriptor, 12, delay);
    // Each full-canvas frame replaces the previous frame, including transparent pixels.
    descriptor.setUint8(15, 0x02);
    const payload = frameChunks(await frame.arrayBuffer());
    const usesAlpha = payload.some((part) => {
      const tag = decoder.decode(part.subarray(0, 4));
      return tag === 'ALPH' || (tag === 'VP8L' && (part[12] & 0x10) !== 0);
    });
    if (usesAlpha) flags |= 0x10;
    chunks.push(chunk('ANMF', descriptor.buffer, ...payload));
  }
  extended.setUint8(0, flags);
  chunks.splice(1, 0, chunk('VP8X', extended.buffer));
  chunks.push(dpiExif(dpi));
  return new Blob([chunk('RIFF', ...chunks)], { type: webpMime });
}
