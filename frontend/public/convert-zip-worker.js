import { zipSync } from './vendor/fflate/fflate.mjs';

self.onmessage = ({ data }) => {
  try {
    const zip = zipSync(Object.fromEntries(data), { level: 0 });
    self.postMessage(zip, [zip.buffer]);
  } catch {
    self.postMessage(null);
  }
};
