/**
 * Detecting images that a chapter repeats from the end of the one before it.
 * They have to be loaded to be compared, so this works on a fingerprint of each
 * image's pixels, falling back to its address if the pixels can't be read.
 */
const WCR_SIZE = 64; // fingerprints are WCR_SIZE x WCR_SIZE greyscale
const WCR_TOLERANCE = 8; // mean difference (of 255) below which two images are the same

const wcrKey = (url) => url.split('?')[0]; // the query carries per-request parameters

/** Fingerprint of the image at `src`; `pixels` is null if the browser won't let us read it. */
function wcrFingerprint(src) {
  return new Promise((resolve) => {
    const key = wcrKey(src);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onerror = () => resolve({ key, pixels: null });
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = WCR_SIZE;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(img, 0, 0, WCR_SIZE, WCR_SIZE);
        const data = context.getImageData(0, 0, WCR_SIZE, WCR_SIZE).data;
        const pixels = [];
        for (let i = 0; i < data.length; i += 4) pixels.push((data[i] + data[i + 1] + data[i + 2]) / 3);
        resolve({ key, pixels, ratio: img.naturalWidth / img.naturalHeight });
      } catch {
        resolve({ key, pixels: null }); // tainted canvas
      }
    };
    img.src = src;
  });
}

function wcrSame(a, b) {
  if (!a.pixels || !b.pixels) return a.key === b.key;
  if (Math.abs(a.ratio - b.ratio) > 0.01) return false;
  let total = 0;
  for (let i = 0; i < a.pixels.length; i++) total += Math.abs(a.pixels[i] - b.pixels[i]);
  return total / a.pixels.length < WCR_TOLERANCE;
}

/** How many images at the start of `next` repeat the end of `previous` (the largest such run). */
function wcrOverlap(previous, next, same = wcrSame) {
  for (let n = Math.min(previous.length, next.length); n > 0; n--) {
    const tail = previous.slice(-n);
    if (tail.every((item, i) => same(item, next[i]))) return n;
  }
  return 0;
}

if (typeof module !== 'undefined') module.exports = { wcrOverlap, wcrSame };
