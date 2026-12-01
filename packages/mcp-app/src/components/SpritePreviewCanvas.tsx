import React, { useEffect, useRef, useState } from 'react';
import { petBridge } from '../mcpClient';

interface SpritePreviewCanvasProps {
  petId: string;
  fallbackUrl: string;
  active?: boolean;
}

const CELL_W = 192;
const CELL_H = 208;
const COLS = 8;
const SAMPLE_W = 32;
const SAMPLE_H = 36;

function detectValidColsForRow(img: HTMLImageElement, row: number, fallbackCount: number): number[] {
  try {
    const off = document.createElement('canvas');
    off.width = SAMPLE_W * COLS;
    off.height = SAMPLE_H;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    if (!ctx) return Array.from({ length: fallbackCount }, (_, i) => i);

    ctx.drawImage(img, 0, row * CELL_H, CELL_W * COLS, CELL_H, 0, 0, off.width, SAMPLE_H);
    const data = ctx.getImageData(0, 0, off.width, SAMPLE_H).data;
    const valid: number[] = [];
    for (let col = 0; col < COLS; col++) {
      let hasPixel = false;
      for (let y = 0; y < SAMPLE_H && !hasPixel; y += 2) {
        for (let x = col * SAMPLE_W; x < (col + 1) * SAMPLE_W; x += 2) {
          if ((data[(y * off.width + x) * 4 + 3] ?? 0) > 16) {
            hasPixel = true;
            break;
          }
        }
      }
      if (hasPixel) valid.push(col);
    }
    if (valid.length > 0) return valid;
  } catch {
    // Ignore CORS fallback
  }
  return Array.from({ length: fallbackCount }, (_, i) => i);
}

export const SpritePreviewCanvas: React.FC<SpritePreviewCanvasProps> = ({
  petId,
  fallbackUrl,
  active = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void petBridge.getSpriteSrc(petId, fallbackUrl).then((src) => {
      if (cancelled || !src) return;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (!cancelled) setImgEl(img);
      };
      img.src = src;
    });
    return () => {
      cancelled = true;
    };
  }, [petId, fallbackUrl]);

  useEffect(() => {
    let raf = 0;
    let frameIdx = 0;
    let lastTs = 0;
    const row = active ? 3 : 0;
    const fps = active ? 6 : 5.5;
    const validCols = imgEl ? detectValidColsForRow(imgEl, row, active ? 4 : 6) : [0];

    const tick = (ts: number) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (imgEl && validCols.length > 0) {
          if (ts - lastTs >= 1000 / fps) {
            frameIdx = (frameIdx + 1) % validCols.length;
            lastTs = ts;
          }
          const col = validCols[frameIdx % validCols.length] ?? 0;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(
            imgEl,
            col * CELL_W,
            row * CELL_H,
            CELL_W,
            CELL_H,
            0,
            0,
            canvas.width,
            canvas.height,
          );
        }
      }
      raf = window.requestAnimationFrame(tick);
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [imgEl, active]);

  return <canvas ref={canvasRef} width={96} height={104} className="preview-canvas" />;
};
