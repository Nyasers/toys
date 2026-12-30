// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * palette.ts —— 配色，跟随 Hana 主题。
 *
 * Canvas 读不到 CSS 变量，所以这里在主题变化时调 readPalette() 读一次
 * getComputedStyle（来自 @toys/ui），预先算出 6 个分组在不同明暗下的颜色表，
 * 渲染循环里只查表取字符串，不进 getComputedStyle。
 */

import { readPalette, toCss, type RGBA } from '@toys/ui';

export interface ScenePalette {
  cardCss: string;
  inkCss: string;
  mutedCss: string;
  wireCss: string;
  wireStrongCss: string;
  controlLineCss: string;
  controlPointCss: string;
  controlFarCss: string;
  /** 6 个分组 × 32 档光照的颜色查找表。 */
  shaded: string[][];
}

const HUE_OFFSETS = [0, 58, 118, 184, 236, 294] as const;
const BUCKETS = 32;

let current: ScenePalette | null = null;

function toHsl(c: RGBA): { h: number; s: number; l: number } {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-6) return { h: 205, s: 0.45, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === c.r) h = ((c.g - c.b) / d) % 6;
  else if (max === c.g) h = (c.b - c.r) / d + 2;
  else h = (c.r - c.g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function hslToRgba(h: number, s: number, l: number): RGBA {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number] = [c, x, 0];
  if (hh < 1) rgb = [c, x, 0];
  else if (hh < 2) rgb = [x, c, 0];
  else if (hh < 3) rgb = [0, c, x];
  else if (hh < 4) rgb = [0, x, c];
  else if (hh < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return { r: rgb[0] + m, g: rgb[1] + m, b: rgb[2] + m, a: 1 };
}

const withAlpha = (c: RGBA, a: number): string =>
  `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${a})`;

export function refreshPalette(): ScenePalette {
  const p = readPalette();
  const accentHsl = toHsl(p.accent);
  const baseSat = Math.min(0.72, Math.max(0.38, accentHsl.s || 0.5));
  // 深底提亮、浅底压暗，保证 6 片颜色既有区分度又不刺眼
  const isDark = p.bg.r * 0.2126 + p.bg.g * 0.7152 + p.bg.b * 0.0722 < 0.35;
  const baseLight = isDark ? 0.62 : 0.54;

  const shaded: string[][] = HUE_OFFSETS.map((offset) => {
    // 让 accent 本身落在第 0 组，其余围绕色环展开；饱和度过低时仍保留适度色度
    const hue = (accentHsl.h + offset) % 360;
    const row: string[] = [];
    for (let b = 0; b < BUCKETS; b++) {
      // shade 因子在 [0.28, 1.08] 之间映射到明度偏移
      const t = b / (BUCKETS - 1);
      const light = Math.max(0.14, Math.min(0.9, baseLight * (0.48 + 0.72 * t)));
      const c = hslToRgba(hue, baseSat * (0.88 + 0.12 * t), light);
      row.push(toCss(c));
    }
    return row;
  });

  current = {
    cardCss: toCss(p.card),
    inkCss: toCss(p.ink),
    mutedCss: toCss(p.muted),
    wireCss: isDark ? 'rgba(12, 16, 24, 0.55)' : 'rgba(255, 255, 255, 0.62)',
    wireStrongCss: withAlpha(p.ink, isDark ? 0.55 : 0.42),
    controlLineCss: withAlpha(p.inkSoft, 0.55),
    controlPointCss: toCss(p.accent),
    controlFarCss: withAlpha(p.muted, 0.5),
    shaded,
  };
  return current;
}

export function getPalette(): ScenePalette {
  return current ?? refreshPalette();
}

/** 查表取某分组在某光照系数（约 0.25..1.1）下的填充色。 */
export function shadedColor(group: number, lightFactor: number): string {
  const pal = getPalette();
  const row = pal.shaded[group % pal.shaded.length];
  const t = (lightFactor - 0.25) / (1.12 - 0.25);
  const idx = Math.max(0, Math.min(BUCKETS - 1, Math.round(t * (BUCKETS - 1))));
  return row[idx];
}
