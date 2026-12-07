const MAX_FALLBACK_BYTES = 5 * 1024 * 1024; // Keep under server 6 MB image limit

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_FALLBACK_BYTES) {
      reject(new Error('Image is too large to send directly.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (
        typeof reader.result === 'string' &&
        /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(reader.result)
      ) {
        resolve(reader.result);
      } else {
        reject(new Error('Unsupported image format.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export async function compressAvatarPhoto(file: File, size = 256): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      if (!srcW || !srcH) {
        readFileAsDataUrl(file).then(resolve).catch(reject);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        readFileAsDataUrl(file).then(resolve).catch(reject);
        return;
      }

      const minSide = Math.min(srcW, srcH);
      const sx = (srcW - minSide) / 2;
      const sy = (srcH - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      readFileAsDataUrl(file).then(resolve).catch(() => reject(new Error('Invalid image')));
    };
    img.src = url;
  });
}

export async function compressChatPhoto(file: File, maxDim = 1080): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    const fallback = () => {
      readFileAsDataUrl(file).then(resolve).catch(() => reject(new Error('Invalid image')));
    };

    img.onload = () => {
      URL.revokeObjectURL(url);
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (!width || !height) {
        fallback();
        return;
      }

      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }

      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          fallback();
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.8);
        if (!compressed || compressed === 'data:,' || !compressed.startsWith('data:image/')) {
          fallback();
          return;
        }
        resolve(compressed);
      } catch {
        fallback();
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      fallback();
    };

    img.src = url;
  });
}
