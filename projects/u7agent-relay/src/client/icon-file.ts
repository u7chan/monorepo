const MAX_BYTES = 8 * 1024;
const BOX = 128;
const MIN_BOX = 32;
const WEBP_QUALITIES = [0.9, 0.75, 0.6, 0.45];

/** 縦横比を保って box に収める。元より大きくはしない。 */
export function fitSize(width: number, height: number, box: number): { width: number; height: number } {
  const scale = Math.min(1, box / Math.max(width, height));

  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 画像を 8 KiB 以下の webp（使えない環境では png）にする。収まらなければ品質、次に大きさを落とす。 */
export async function fileToIcon(file: File): Promise<string> {
  let bitmap: ImageBitmap;

  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("画像として読み込めませんでした。別のファイルを選んでください。");
  }

  try {
    for (let box = BOX; box >= MIN_BOX; box /= 2) {
      const blob = await encode(draw(bitmap, box));

      if (blob.size <= MAX_BYTES) {
        return await toDataUrl(blob);
      }
    }
  } finally {
    bitmap.close();
  }

  throw new Error("8 KiB まで小さくできませんでした。別の画像を選んでください。");
}

function draw(bitmap: ImageBitmap, box: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitSize(bitmap.width, bitmap.height, box));
  const context = canvas.getContext("2d");

  if (!context) {
    throw new Error("画像を変換できませんでした。");
  }

  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

  return canvas;
}

async function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  let smallest: Blob | null = null;

  for (const quality of WEBP_QUALITIES) {
    smallest = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));

    // webp を書き出せないブラウザーは png を返す。品質を変えても結果は同じなので抜ける。
    if (!smallest || smallest.type !== "image/webp" || smallest.size <= MAX_BYTES) {
      break;
    }
  }

  if (!smallest) {
    throw new Error("画像を変換できませんでした。");
  }

  return smallest;
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("画像を読み込めませんでした。"));
    reader.readAsDataURL(blob);
  });
}
