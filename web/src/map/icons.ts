import type { TransitMode } from '../types.ts';
import { normalizeHex } from '../lib/color.ts';

export const MODE_COLORS: Record<TransitMode, string> = {
  bus: '#22d3ee',
  rail: '#f59e0b',
  ferry: '#60a5fa',
  tram: '#a3e635',
  other: '#a78bfa',
};

export function vehicleIconId(mode: TransitMode, color: string | undefined, directional: boolean) {
  const c = normalizeHex(color, MODE_COLORS[mode] ?? MODE_COLORS.other).slice(1);
  return `veh-${mode}-${c}-${directional ? 'd' : 'n'}`;
}

const PR = 2; // pixel ratio
const SIZE = 30; // logical px

/** Draw a vehicle icon (pointing north) for an id produced by vehicleIconId. */
export function drawVehicleIcon(id: string): { width: number; height: number; data: Uint8Array } | null {
  const m = /^veh-(\w+)-([0-9a-f]{6})-([dn])$/.exec(id);
  if (!m) return null;
  const mode = m[1] as TransitMode;
  const color = '#' + m[2];
  const directional = m[3] === 'd';
  const px = SIZE * PR;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(PR, PR);
  const cx = SIZE / 2;
  const cy = SIZE / 2 + 1.5;

  // heading pointer
  if (directional) {
    ctx.beginPath();
    ctx.moveTo(cx, 1.2);
    ctx.lineTo(cx + 5.2, cy - 6.5);
    ctx.lineTo(cx - 5.2, cy - 6.5);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fill();
  }

  const shape = () => {
    ctx.beginPath();
    switch (mode) {
      case 'rail': {
        const w = 17,
          h = 17,
          r = 4;
        roundRect(ctx, cx - w / 2, cy - h / 2, w, h, r);
        break;
      }
      case 'ferry': {
        const r = 9.5;
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        break;
      }
      case 'tram': {
        const r = 8.5;
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i - Math.PI / 2;
          const x = cx + r * Math.cos(a);
          const y = cy + r * Math.sin(a);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        break;
      }
      default:
        ctx.arc(cx, cy, 7.2, 0, Math.PI * 2);
    }
  };
  // dark halo
  shape();
  ctx.lineWidth = 3.4;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke();
  // fill + light ring
  shape();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.stroke();
  // inner mode mark
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  if (mode === 'rail') {
    ctx.fillRect(cx - 4, cy - 1, 8, 2);
  } else if (mode === 'ferry') {
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (mode === 'tram') {
    ctx.fillRect(cx - 1, cy - 4, 2, 8);
  }
  const img = ctx.getImageData(0, 0, px, px);
  return { width: px, height: px, data: new Uint8Array(img.data.buffer) };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const ICON_PIXEL_RATIO = PR;
