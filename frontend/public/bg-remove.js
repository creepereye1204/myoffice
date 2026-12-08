const SIZE = 320;
let worker;

function predictMask(pixels, onProcessing) {
  worker ??= new Worker(new URL('./bg-remove-worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const fail = () => {
      listeners.abort();
      worker.terminate();
      worker = undefined;
      reject(new Error('배경 제거에 실패했습니다'));
    };
    worker.addEventListener('message', ({ data }) => {
      if (data.type === 'processing') {
        onProcessing();
      } else if (data.type === 'result') {
        listeners.abort();
        resolve(data.mask);
      } else {
        fail();
      }
    }, options);
    worker.addEventListener('error', fail, options);
    worker.addEventListener('messageerror', fail, options);
    try {
      worker.postMessage({ pixels, size: SIZE }, [pixels.buffer]);
    } catch {
      fail();
    }
  });
}

export async function applyBackgroundMask(canvas, onProcessing) {
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskCanvas.height = SIZE;
  const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
  maskCtx.drawImage(canvas, 0, 0, SIZE, SIZE);
  const { data } = maskCtx.getImageData(0, 0, SIZE, SIZE);
  const mask = await predictMask(data, onProcessing);
  maskCtx.putImageData(new ImageData(mask, SIZE, SIZE), 0, 0);

  const ctx = canvas.getContext('2d');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(maskCanvas, 0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';
}
