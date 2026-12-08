import { env, InferenceSession, Tensor } from './vendor/onnxruntime/ort.wasm.min.mjs';

env.wasm.wasmPaths = '/vendor/onnxruntime/';
env.wasm.numThreads = 1;

let session;

self.onmessage = async ({ data: { pixels, size } }) => {
  try {
    if (!session) {
      session = await InferenceSession.create('/vendor/models/u2netp.onnx', {
        executionProviders: ['wasm'],
      });
    }
    self.postMessage({ type: 'processing' });

    const area = size * size;
    const input = new Float32Array(3 * area);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let channel = 0; channel < 3; channel++) {
      for (let i = 0; i < area; i++) {
        input[channel * area + i] = (pixels[i * 4 + channel] / 255 - mean[channel]) / std[channel];
      }
    }

    const outputName = session.outputNames[0];
    const outputs = await session.run({
      [session.inputNames[0]]: new Tensor('float32', input, [1, 3, size, size]),
    }, [outputName]);
    const output = outputs[outputName];
    try {
      const saliency = output.data;
      let min = Infinity;
      let max = -Infinity;
      for (const value of saliency) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
      const range = max - min;
      if (saliency.length !== area || !Number.isFinite(range) || range <= 0) {
        throw new Error('Invalid saliency mask');
      }
      const mask = new Uint8ClampedArray(area * 4);
      for (let i = 0; i < area; i++) mask[i * 4 + 3] = (saliency[i] - min) / range * 255;
      self.postMessage({ type: 'result', mask }, [mask.buffer]);
    } finally {
      output.dispose();
    }
  } catch {
    self.postMessage({ type: 'error' });
  }
};
