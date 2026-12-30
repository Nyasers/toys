// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * palette.ts —— 从 @toys/ui 主题 token 读一次颜色。
 *
 * Canvas 2D 的 fillStyle 在像素缓冲（ImageData）里用不了 CSS var()，
 * 所以统一用 readPalette() 把 --bg / --bg-card / --text / --accent / --coral
 * 等 token 解析成 RGBA，主题切换时由外部调 refreshPalette() 重读，不进每帧循环。
 */

import { mix, readPalette, toCss, type Palette, type RGBA } from '@toys/ui';

export interface RenderColors {
  /** 画布底色（与卡片底色一致）。 */
  background: RGBA;
  backgroundCss: string;
  line: string;
  strokeOnFace: string;
  faintLine: string;
  text: string;
  accent: string;
  axisX: string;
  axisY: string;
  axisZ: string;
  accentRgb: RGBA;
  coralRgb: RGBA;
}

let current: RenderColors | null = null;

export function refreshPalette(): void {
  const p: Palette = readPalette();
  current = {
    background: p.card,
    backgroundCss: toCss(p.card),
    line: toCss(p.edge),
    strokeOnFace: toCss({ ...p.ink, a: 0.24 }),
    faintLine: toCss({ ...p.muted, a: 0.35 }),
    text: toCss(p.ink),
    accent: toCss(p.accent),
    axisX: toCss(p.coral),
    axisY: toCss(p.accent),
    axisZ: toCss(mix(p.accent, p.ink, 0.45)),
    accentRgb: p.accent,
    coralRgb: p.coral,
  };
}

export function getColors(): RenderColors {
  if (!current) refreshPalette();
  return current!;
}

/** 面基础色：在主题强调色与暖色之间按 tint（0..1）插值，保证配色跟随主题且色带可控。 */
export function faceBaseRgb(tint: number): [number, number, number] {
  const c = getColors();
  const rgb = mix(c.accentRgb, c.coralRgb, tint);
  return [Math.round(rgb.r * 255), Math.round(rgb.g * 255), Math.round(rgb.b * 255)];
}

/** 给基础色乘光照系数（含环境光下限），返回 CSS 颜色与 0..255 整型分量。 */
export function shadeRgb(
  base: readonly [number, number, number],
  factor: number,
): { css: string; r: number; g: number; b: number } {
  const r = Math.min(255, Math.round(base[0] * factor));
  const g = Math.min(255, Math.round(base[1] * factor));
  const b = Math.min(255, Math.round(base[2] * factor));
  return { css: `rgb(${r}, ${g}, ${b})`, r, g, b };
}
