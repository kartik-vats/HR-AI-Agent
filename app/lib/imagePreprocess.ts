import sharp from "sharp";

export interface ImageQualityReport {
  width: number;
  height: number;
  isLowContrast: boolean;
  isBlurry: boolean;
  excessivelyBlurry: boolean;
  needsPreprocessing: boolean;
  blurVariance: number;
  contrastStdDev: number;
  warnings: string[];
}

export interface ImagePreprocessResult {
  originalBuffer: Buffer;
  processedBuffer: Buffer | null;
  preprocessingApplied: string[];
  quality: ImageQualityReport;
}

/**
 * Estimates edge sharpness using a discrete Laplacian filter variance on a downsampled grayscale buffer.
 * Higher variance indicates sharper edges; very low variance indicates blur.
 */
async function estimateBlurVariance(buffer: Buffer): Promise<number> {
  const { data, info } = await sharp(buffer)
    .rotate()
    .grayscale()
    .resize(320, 320, { fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  if (w < 3 || h < 3) return 0;

  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap =
        4 * data[idx] -
        data[idx - 1] -
        data[idx + 1] -
        data[idx - w] -
        data[idx + w];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  return Number((sumSq / count - mean * mean).toFixed(2));
}

export async function analyzeImageQuality(buffer: Buffer): Promise<ImageQualityReport> {
  const warnings: string[] = [];
  const image = sharp(buffer);
  const metadata = await image.metadata();
  const stats = await image.clone().grayscale().stats();

  const width = metadata.width || 0;
  const height = metadata.height || 0;
  const contrastStdDev = Number((stats.channels[0]?.stdev ?? 50).toFixed(2));
  const blurVariance = await estimateBlurVariance(buffer);

  const isLowContrast = contrastStdDev < 28;
  const isBlurry = blurVariance < 95;
  const excessivelyBlurry = blurVariance < 12 || (width > 0 && width < 220) || (height > 0 && height < 220);
  const hasExifRotation = Boolean(metadata.orientation && metadata.orientation > 1);
  const isSmall = width > 0 && width < 900;
  const isOversized = width > 2800 || height > 2800;

  if (hasExifRotation) warnings.push(`EXIF orientation ${metadata.orientation} auto-rotation needed`);
  if (isLowContrast) warnings.push(`Low image contrast detected (std-dev: ${contrastStdDev})`);
  if (excessivelyBlurry) {
    warnings.push(`Image is excessively blurry or low resolution (sharpness: ${blurVariance}, ${width}x${height})`);
  } else if (isBlurry) {
    warnings.push(`Mild image blur detected (sharpness variance: ${blurVariance})`);
  }
  if (isSmall) warnings.push(`Low image width (${width}px); upscaling recommended for OCR`);

  const needsPreprocessing =
    hasExifRotation || isLowContrast || isBlurry || isSmall || isOversized;

  return {
    width,
    height,
    isLowContrast,
    isBlurry,
    excessivelyBlurry,
    needsPreprocessing,
    blurVariance,
    contrastStdDev,
    warnings,
  };
}

/**
 * Performs selective, non-destructive image preprocessing for OCR and vision readability.
 * Preserves faint handwritten strokes, decimal points, and currency symbols by avoiding harsh binarization.
 */
export async function preprocessImageSelectively(
  buffer: Buffer,
  forcePreprocess = false
): Promise<ImagePreprocessResult> {
  const quality = await analyzeImageQuality(buffer);
  const steps: string[] = [];

  if (!quality.needsPreprocessing && !forcePreprocess) {
    return {
      originalBuffer: buffer,
      processedBuffer: null,
      preprocessingApplied: [],
      quality,
    };
  }

  let pipeline = sharp(buffer).rotate(); // Fixes EXIF orientation automatically
  steps.push("auto-orient");

  if (quality.width > 0 && quality.width < 1100) {
    pipeline = pipeline.resize({ width: 1400, withoutEnlargement: false });
    steps.push("upscale-1400w");
  } else if (quality.width > 2600 || quality.height > 2600) {
    pipeline = pipeline.resize({ width: 2200, height: 2200, fit: "inside" });
    steps.push("downscale-2200max");
  }

  pipeline = pipeline.grayscale();
  steps.push("grayscale");

  if (quality.isLowContrast || forcePreprocess) {
    pipeline = pipeline.normalize();
    steps.push("contrast-normalize");
  }

  if (quality.isBlurry || forcePreprocess) {
    pipeline = pipeline.median(3).sharpen({ sigma: 1.0 });
    steps.push("median-denoise", "gentle-sharpen");
  }

  const processedBuffer = await pipeline.png().toBuffer();

  return {
    originalBuffer: buffer,
    processedBuffer,
    preprocessingApplied: steps,
    quality,
  };
}
