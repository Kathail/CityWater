import type maplibregl from "maplibre-gl";

/**
 * Crisp, offline-safe Retina canvas icons registered with MapLibre via
 * `map.addImage(...)` (pixelRatio = 2).
 *
 * Uses raw 2D canvas RGBA buffers instead of `data:image/svg+xml` URLs or
 * external font glyphs so strict CSP and offline iPad PWA sessions render
 * fire hydrants and water valves cleanly with zero network dependencies.
 */

export const MAP_ICON_IDS = {
  hydrant: "cw-hydrant",
  hydrantOos: "cw-hydrant-oos",
  valve: "cw-valve",
  valveSeized: "cw-valve-seized",
} as const;

const ICON_PX = 48; // Rendered at 24x24 CSS px with pixelRatio: 2

function createCanvas(): [HTMLCanvasElement, CanvasRenderingContext2D] | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = ICON_PX;
  canvas.height = ICON_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, ICON_PX, ICON_PX);
  return [canvas, ctx];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function renderHydrantIcon(outOfService: boolean): ImageData | null {
  const pair = createCanvas();
  if (!pair) return null;
  const [, ctx] = pair;

  // Outer dark contrast plate so the badge pops over any map tile or trunk main
  drawRoundedRect(ctx, 4, 4, 40, 40, 9);
  ctx.fillStyle = "#020617";
  ctx.fill();

  // Inner vivid hydrant badge (fire-engine red when active, deep rose when bagged/OOS)
  drawRoundedRect(ctx, 7, 7, 34, 34, 7);
  ctx.fillStyle = outOfService ? "#4c0519" : "#dc2626";
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = outOfService ? "#fb7185" : "#fecaca";
  ctx.stroke();

  // Bold geometric "H" (hand-drawn paths so rendering never depends on system fonts)
  ctx.fillStyle = outOfService ? "#fda4af" : "#ffffff";
  ctx.fillRect(15.5, 14, 4.2, 20);
  ctx.fillRect(28.3, 14, 4.2, 20);
  ctx.fillRect(15.5, 22, 17, 4);

  if (outOfService) {
    // High-contrast OOS diagonal slash
    ctx.strokeStyle = "#fb7185";
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(12, 36);
    ctx.lineTo(36, 12);
    ctx.stroke();
  }

  return ctx.getImageData(0, 0, ICON_PX, ICON_PX);
}

function renderValveIcon(seized: boolean): ImageData | null {
  const pair = createCanvas();
  if (!pair) return null;
  const [, ctx] = pair;
  const cx = ICON_PX / 2;
  const cy = ICON_PX / 2;

  // Dark outer backing halo for crisp separation from streets and mains
  ctx.beginPath();
  ctx.arc(cx, cy, 21, 0, Math.PI * 2);
  ctx.fillStyle = "#020617";
  ctx.fill();

  // Main valve disc + high-contrast ring (signal cyan operable, bright amber seized)
  ctx.beginPath();
  ctx.arc(cx, cy, 17.5, 0, Math.PI * 2);
  ctx.fillStyle = seized ? "#451a03" : "#082f49";
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = seized ? "#f59e0b" : "#67e8f9";
  ctx.stroke();

  if (seized) {
    // Crisp amber X for seized / inoperable valves
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 3.6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(16, 16);
    ctx.lineTo(32, 32);
    ctx.moveTo(32, 16);
    ctx.lineTo(16, 32);
    ctx.stroke();
  } else {
    // Classic municipal GIS gate-valve bowtie (▷◁)
    ctx.fillStyle = "#e0f2fe";
    ctx.strokeStyle = "#67e8f9";
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "round";

    // Left triangle pointing right to center
    ctx.beginPath();
    ctx.moveTo(13.5, 16.5);
    ctx.lineTo(23.5, 24);
    ctx.lineTo(13.5, 31.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Right triangle pointing left to center
    ctx.beginPath();
    ctx.moveTo(34.5, 16.5);
    ctx.lineTo(24.5, 24);
    ctx.lineTo(34.5, 31.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Center valve stem dot
    ctx.beginPath();
    ctx.arc(cx, cy, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = "#67e8f9";
    ctx.fill();
  }

  return ctx.getImageData(0, 0, ICON_PX, ICON_PX);
}

/**
 * Idempotently register custom hydrant & valve icons onto a MapLibre instance.
 * Safe to call after every style load / basemap swap.
 */
export function registerAssetMapIcons(map: maplibregl.Map): void {
  if (typeof map.hasImage !== "function" || typeof map.addImage !== "function") return;

  const entries: Array<[string, () => ImageData | null]> = [
    [MAP_ICON_IDS.hydrant, () => renderHydrantIcon(false)],
    [MAP_ICON_IDS.hydrantOos, () => renderHydrantIcon(true)],
    [MAP_ICON_IDS.valve, () => renderValveIcon(false)],
    [MAP_ICON_IDS.valveSeized, () => renderValveIcon(true)],
  ];

  for (const [id, factory] of entries) {
    if (map.hasImage(id)) continue;
    const data = factory();
    if (!data) continue;
    map.addImage(id, data, { pixelRatio: 2 });
  }
}
