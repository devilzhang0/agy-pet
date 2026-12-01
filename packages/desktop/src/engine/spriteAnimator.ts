import {
  CODEX_CELL_HEIGHT,
  CODEX_CELL_WIDTH,
  CODEX_COLUMNS,
  ROW_FRAME_CONFIG,
} from '../types/pet';

const ANIMATION_ROWS = 9;
const SAMPLE_CELL_W = 48;
const SAMPLE_CELL_H = 52;

function buildFallbackCols(row: number): number[] {
  const count = ROW_FRAME_CONFIG[row]?.frames ?? CODEX_COLUMNS;
  return Array.from({ length: count }, (_, idx) => idx);
}

function scanNonEmptyColumns(img: HTMLImageElement): Map<number, number[]> {
  const map = new Map<number, number[]>();
  try {
    const offscreen = document.createElement('canvas');
    const totalW = SAMPLE_CELL_W * CODEX_COLUMNS;
    const totalH = SAMPLE_CELL_H * ANIMATION_ROWS;
    offscreen.width = totalW;
    offscreen.height = totalH;
    const ctx = offscreen.getContext('2d', { willReadFrequently: true });
    if (!ctx) return map;

    const srcH = Math.min(img.naturalHeight, CODEX_CELL_HEIGHT * ANIMATION_ROWS);
    const rowsPresent = Math.max(1, Math.floor(srcH / CODEX_CELL_HEIGHT));
    ctx.drawImage(
      img,
      0,
      0,
      CODEX_CELL_WIDTH * CODEX_COLUMNS,
      rowsPresent * CODEX_CELL_HEIGHT,
      0,
      0,
      totalW,
      rowsPresent * SAMPLE_CELL_H,
    );

    const rgba = ctx.getImageData(0, 0, totalW, rowsPresent * SAMPLE_CELL_H).data;
    for (let row = 0; row < rowsPresent; row++) {
      const cols: number[] = [];
      for (let col = 0; col < CODEX_COLUMNS; col++) {
        if (cellHasOpaquePixel(rgba, totalW, row, col)) {
          cols.push(col);
        }
      }
      if (cols.length > 0) {
        map.set(row, cols);
      }
    }
  } catch (err) {
    console.warn('[SpriteAnimator] Fallback to standard Codex frame counts:', err);
  }
  return map;
}

function cellHasOpaquePixel(
  rgba: Uint8ClampedArray,
  strideW: number,
  row: number,
  col: number,
): boolean {
  const startX = col * SAMPLE_CELL_W;
  const startY = row * SAMPLE_CELL_H;
  for (let y = startY; y < startY + SAMPLE_CELL_H; y += 2) {
    for (let x = startX; x < startX + SAMPLE_CELL_W; x += 2) {
      const alpha = rgba[(y * strideW + x) * 4 + 3] ?? 0;
      if (alpha > 16) return true;
    }
  }
  return false;
}

export class SpriteAnimator {
  private image: HTMLImageElement | null = null;
  private validColsByRow = new Map<number, number[]>();
  private currentUrl = '';
  private frameIndex = 0;
  private lastFrameTime = 0;
  private currentRow = 0;
  private spriteVersion: 1 | 2 = 1;
  private gazeSector: number | null = null;

  public loadSheet(url: string, version: 1 | 2 = 1): Promise<void> {
    this.spriteVersion = version;
    if (!url || url === this.currentUrl) {
      return Promise.resolve();
    }
    this.currentUrl = url;
    return new Promise((resolvePromise, rejectPromise) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.validColsByRow = scanNonEmptyColumns(img);
        this.image = img;
        this.frameIndex = 0;
        resolvePromise();
      };
      img.onerror = () => {
        rejectPromise(new Error(`Failed to load spritesheet: ${url}`));
      };
      img.src = url;
    });
  }

  public setRow(row: number): void {
    if (row !== this.currentRow) {
      this.currentRow = row;
      this.frameIndex = 0;
    }
  }

  public setGazeSector(sector: number | null): void {
    this.gazeSector = sector;
  }

  public drawFrame(ctx: CanvasRenderingContext2D, timestamp: number): void {
    const { width, height } = ctx.canvas;
    if (!this.image) {
      this.drawFallbackPlaceholder(ctx, width, height);
      return;
    }

    const useGaze =
      this.spriteVersion === 2 &&
      this.currentRow === 0 &&
      this.gazeSector !== null &&
      this.image.naturalHeight >= CODEX_CELL_HEIGHT * 11;

    let sx = 0;
    let sy = 0;

    if (useGaze && this.gazeSector !== null) {
      const clamped = ((this.gazeSector % 16) + 16) % 16;
      const gazeRow = 9 + Math.floor(clamped / 8);
      const gazeCol = clamped % 8;
      sx = gazeCol * CODEX_CELL_WIDTH;
      sy = gazeRow * CODEX_CELL_HEIGHT;
    } else {
      const validCols =
        this.validColsByRow.get(this.currentRow) ?? buildFallbackCols(this.currentRow);
      const fps = ROW_FRAME_CONFIG[this.currentRow]?.fps ?? 6;
      if (timestamp - this.lastFrameTime >= 1000 / fps) {
        this.frameIndex = (this.frameIndex + 1) % validCols.length;
        this.lastFrameTime = timestamp;
      }
      const col = validCols[this.frameIndex % validCols.length] ?? 0;
      sx = col * CODEX_CELL_WIDTH;
      sy = this.currentRow * CODEX_CELL_HEIGHT;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      this.image,
      sx,
      sy,
      CODEX_CELL_WIDTH,
      CODEX_CELL_HEIGHT,
      0,
      0,
      width,
      height,
    );
  }

  private drawFallbackPlaceholder(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(width * 0.25, height * 0.3, width * 0.5, height * 0.45);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(width * 0.32, height * 0.38, width * 0.36, height * 0.22);
  }
}
