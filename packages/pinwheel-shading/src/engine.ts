// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * engine.ts —— 时间推进、视角矩阵、三幅软件帧缓冲的调度。
 *
 * React 不进入 rAF：滑块改参数时只调 updateSettings，主题切换时只调
 * refreshPalette（重读一次 getComputedStyle，结果缓存到渲染器里）。
 */

import { mix, readPalette, type RGBA } from '@toys/ui';
import { buildPinwheelMesh } from './geometry';
import { SoftwareRasterizer, type RgbColor, type ShadingModel } from './raster';

export const RASTER_WIDTH = 256;
export const RASTER_HEIGHT = 256;

export interface ShadingSettings {
  /** 每片叶子沿 u、v 的网格段数。 */
  subdivision: number;
  /** 叶面弯曲/扭转幅度。 */
  cup: number;
  /** 光方向方位角（度）。 */
  azimuth: number;
  /** 光方向高度角（度）。 */
  elevation: number;
  ambient: number;
  diffuse: number;
  specular: number;
  shininess: number;
  /** 绕自身 Z 轴的转速，单位圈/秒。 */
  speed: number;
  paused: boolean;
  wireframe: boolean;
}

export const DEFAULT_SETTINGS: ShadingSettings = {
  subdivision: 8,
  cup: 0.34,
  azimuth: 38,
  elevation: 36,
  ambient: 0.16,
  diffuse: 0.78,
  specular: 0.7,
  shininess: 42,
  speed: 0.18,
  paused: false,
  wireframe: false,
};

export interface ShadingController {
  updateSettings(next: ShadingSettings): void;
  refreshPalette(): void;
  resetView(): void;
  dispose(): void;
}

const MODELS: readonly ShadingModel[] = ['flat', 'gouraud', 'phong'];
const TAU = Math.PI * 2;

type Matrix3 = readonly number[];

function multiply3(a: Matrix3, b: Matrix3): number[] {
  const out = new Array<number>(9).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] =
        a[row * 3]! * b[col]! +
        a[row * 3 + 1]! * b[3 + col]! +
        a[row * 3 + 2]! * b[6 + col]!;
    }
  }
  return out;
}

function viewMatrix(yaw: number, pitch: number, spin: number): number[] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cs = Math.cos(spin);
  const ss = Math.sin(spin);
  const ry: Matrix3 = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const rx: Matrix3 = [1, 0, 0, 0, cp, -sp, 0, sp, cp];
  const rz: Matrix3 = [cs, -ss, 0, ss, cs, 0, 0, 0, 1];
  return multiply3(multiply3(ry, rx), rz);
}

const toRgb = (c: RGBA): RgbColor => ({ r: c.r, g: c.g, b: c.b });

const rgbaCss = (c: RGBA, alpha: number): string =>
  `rgba(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)}, ${alpha})`;

const clamp = (value: number, lo: number, hi: number): number =>
  value < lo ? lo : value > hi ? hi : value;

export function mountShading(
  canvases: readonly HTMLCanvasElement[],
  initial: ShadingSettings,
  statsEl: HTMLElement | null,
): ShadingController {
  if (canvases.length !== MODELS.length) {
    throw new Error(`着色画布数量应为 ${MODELS.length}，实际为 ${canvases.length}`);
  }

  let settings: ShadingSettings = { ...initial };
  const targets = canvases.map((canvas) => {
    const target = new SoftwareRasterizer(RASTER_WIDTH, RASTER_HEIGHT);
    target.bind(canvas);
    return target;
  });

  let mesh = buildPinwheelMesh(settings.subdivision, settings.cup);
  let materials: RgbColor[] = [];
  let wireColor = 'rgba(128,128,128,0.22)';
  let accentColor = 'rgba(80,160,200,0.95)';
  let inkColor = 'rgba(220,220,220,0.9)';
  let panelColor = 'rgba(20,24,32,0.82)';

  let yaw = -0.36;
  let pitch = 0.44;
  let spin = 0.15;
  let dirty = true;
  let disposed = false;
  let rafId = 0;
  let lastTime = performance.now();
  let statsTime = lastTime;
  let renderedSinceStats = 0;

  const refreshPalette = (): void => {
    const palette = readPalette();
    materials = [
      toRgb(palette.accent),
      toRgb(mix(palette.accent, palette.coral, 0.3)),
      toRgb(mix(palette.accent, palette.coral, 0.65)),
      toRgb(palette.coral),
      toRgb(mix(palette.inkSoft, palette.accent, 0.28)),
    ];
    targets.forEach((target) => {
      target.setBackground(
        toRgb(mix(palette.card, palette.accent, 0.05)),
        toRgb(mix(palette.bg, palette.card, 0.55)),
      );
    });
    wireColor = rgbaCss(palette.ink, 0.2);
    accentColor = rgbaCss(palette.accent, 0.95);
    inkColor = rgbaCss(palette.inkSoft, 0.95);
    panelColor = rgbaCss(palette.bg, 0.85);
    dirty = true;
  };

  refreshPalette();
  if (statsEl) {
    statsEl.textContent = `${RASTER_WIDTH}×${RASTER_HEIGHT} 软件光栅 · ${mesh.triangleCount} 三角形/幅`;
  }

  const renderFrame = (): void => {
    const az = (settings.azimuth * Math.PI) / 180;
    const el = (settings.elevation * Math.PI) / 180;
    // 方位角绕竖直 Y 轴量，高度角抬高光源；light 指向光源本身。
    const lightX = Math.cos(el) * Math.sin(az);
    const lightY = Math.sin(el);
    const lightZ = Math.cos(el) * Math.cos(az);
    const matrix = viewMatrix(yaw, pitch, spin);

    const common = {
      matrix,
      ambient: settings.ambient,
      diffuse: settings.diffuse,
      specular: settings.specular,
      shininess: settings.shininess,
      lightX,
      lightY,
      lightZ,
      materials,
      wireframe: settings.wireframe,
      wireColor,
      accentColor,
      inkColor,
      panelColor,
    };

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]!;
      const opts = { ...common, model: MODELS[i]! };
      target.render(mesh, opts);
      target.present(opts, mesh);
    }
    dirty = false;
    renderedSinceStats++;
  };

  const tick = (now: number): void => {
    if (disposed) return;
    // 标签页切走时 rAF 会停，回来后 dt 可能数十秒；上限防止角度猛跳。
    const dt = clamp((now - lastTime) / 1000, 0, 0.05);
    lastTime = now;

    if (!settings.paused) {
      spin = (spin + settings.speed * TAU * dt) % TAU;
      dirty = true;
    }
    if (dirty) renderFrame();

    const windowMs = now - statsTime;
    if (windowMs >= 500 && statsEl) {
      const fps = Math.round((renderedSinceStats * 1000) / windowMs);
      const stateText = settings.paused ? '已暂停' : `${fps} fps`;
      statsEl.textContent = `${stateText} · ${RASTER_WIDTH}×${RASTER_HEIGHT} 软件光栅 · ${mesh.triangleCount} 三角形/幅`;
      renderedSinceStats = 0;
      statsTime = now;
    }
    rafId = requestAnimationFrame(tick);
  };

  const resetView = (): void => {
    yaw = -0.36;
    pitch = 0.44;
    spin = 0.15;
    dirty = true;
  };

  const abort = new AbortController();
  const signal = abort.signal;

  for (const canvas of canvases) {
    let pointerId: number | null = null;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener(
      'pointerdown',
      (ev) => {
        pointerId = ev.pointerId;
        lastX = ev.clientX;
        lastY = ev.clientY;
        canvas.setPointerCapture(ev.pointerId);
        canvas.classList.add('is-dragging');
      },
      { signal },
    );
    canvas.addEventListener(
      'pointermove',
      (ev) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - lastX;
        const dy = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        yaw += dx * 0.009;
        pitch = clamp(pitch + dy * 0.009, -1.48, 1.48);
        dirty = true;
      },
      { signal },
    );
    const endDrag = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
      pointerId = null;
      canvas.classList.remove('is-dragging');
    };
    canvas.addEventListener('pointerup', endDrag, { signal });
    canvas.addEventListener('pointercancel', endDrag, { signal });
    canvas.addEventListener('dblclick', resetView, { signal });
  }

  rafId = requestAnimationFrame(tick);

  return {
    updateSettings(next) {
      const rebuild =
        next.subdivision !== settings.subdivision || next.cup !== settings.cup;
      settings = { ...next };
      if (rebuild) mesh = buildPinwheelMesh(settings.subdivision, settings.cup);
      dirty = true;
    },
    refreshPalette,
    resetView,
    dispose() {
      disposed = true;
      abort.abort();
      cancelAnimationFrame(rafId);
    },
  };
}
