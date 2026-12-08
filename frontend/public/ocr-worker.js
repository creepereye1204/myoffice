import Tesseract from './vendor/tesseract/tesseract.esm.min.js';

let worker;

self.onmessage = async ({ data: { langs, image, pdf } }) => {
  try {
    if (langs) {
      worker = await Tesseract.createWorker(langs, 1, {
        workerPath: '/vendor/tesseract/worker.min.js',
        corePath: '/vendor/tesseract/core',
        langPath: '/vendor/tesseract/lang',
        gzip: true,
        cacheMethod: 'write',
        workerBlobURL: false,
        logger: ({ status, progress }) => self.postMessage({ status, progress }),
        errorHandler: () => self.postMessage({ error: true }),
      });
      if (pdf) await worker.setParameters({ user_defined_dpi: '200' });
      self.postMessage({ ready: true });
      return;
    }
    const { data } = await worker.recognize(image, {}, { text: true, pdf });
    self.postMessage({ result: { text: data.text, pdf: data.pdf } });
  } catch {
    self.postMessage({ error: true });
  }
};
