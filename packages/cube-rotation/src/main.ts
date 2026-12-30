// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * main.ts —— DOM 装配与主循环（全包唯一的 requestAnimationFrame 起点）。
 *
 * React 只负责把静态 DOM 渲染出来；挂载后滑块、拖拽惯性、矩阵读数与 Canvas 绘制
 * 都在这里直接读写，避免每帧经过 React 重渲染。主题色只在 refresh() 时重读。
 */

import { getMesh } from './geometry';
import type { ShapeId } from './geometry';
import { refreshPalette } from './palette';
import { renderScene, type DrawMode, type OrderMode, type ProjectionMode, type RenderParams } from './renderer';

export interface CubeAppHandle {
  refresh(): void;
  dispose(): void;
}

const DEFAULTS = {
  yaw: 32,
  pitch: -24,
  roll: 18,
  fovDeg: 45,
  camDist: 6.8,
};

const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少 DOM 节点 #${id}`);
  return node as T;
}

export function mountCubeRotation(): CubeAppHandle {
  refreshPalette();

  const canvas = el<HTMLCanvasElement>('cv');
  const wrap = el<HTMLElement>('canvasWrap');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D');

  const state = {
    ...DEFAULTS,
    shape: 'cube' as ShapeId,
    projection: 'perspective' as ProjectionMode,
    order: 'painter' as OrderMode,
    drawMode: 'fill' as DrawMode,
    backfaceCulling: true,
    showAxes: true,
    showFaceLabels: false,
    showHiddenEdges: true,
    autoSpin: true,
  };

  // 拖拽惯性速度（度/秒），只跟踪 yaw 与 pitch。
  let velYaw = 0;
  let velPitch = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let lastMoveTime = 0;

  const sliders = {
    yaw: el<HTMLInputElement>('s-yaw'),
    pitch: el<HTMLInputElement>('s-pitch'),
    roll: el<HTMLInputElement>('s-roll'),
    fov: el<HTMLInputElement>('s-fov'),
    dist: el<HTMLInputElement>('s-dist'),
  };
  const outs = {
    yaw: el<HTMLOutputElement>('v-yaw'),
    pitch: el<HTMLOutputElement>('v-pitch'),
    roll: el<HTMLOutputElement>('v-roll'),
    fov: el<HTMLOutputElement>('v-fov'),
    dist: el<HTMLOutputElement>('v-dist'),
  };

  function syncAngleControls(): void {
    sliders.yaw.value = String(Math.round(state.yaw));
    sliders.pitch.value = String(Math.round(state.pitch));
    sliders.roll.value = String(Math.round(state.roll));
    outs.yaw.value = `${Math.round(state.yaw)}°`;
    outs.pitch.value = `${Math.round(state.pitch)}°`;
    outs.roll.value = `${Math.round(state.roll)}°`;
  }

  function syncCameraControls(): void {
    sliders.fov.value = String(state.fovDeg);
    sliders.dist.value = String(state.camDist);
    outs.fov.value = `${state.fovDeg}°`;
    outs.dist.value = state.camDist.toFixed(1);
  }

  function bindSeg(id: string, attr: string, onPick: (value: string) => void): (value: string) => void {
    const box = el<HTMLElement>(id);
    const buttons = Array.from(box.querySelectorAll<HTMLButtonElement>('button')).filter((b) => b.dataset[attr] !== undefined);
    const highlight = (value: string): void => {
      for (const b of buttons) {
        const active = b.dataset[attr] === value;
        b.classList.toggle('on', active);
        b.setAttribute('aria-pressed', String(active));
      }
    };
    for (const b of buttons) {
      b.addEventListener('click', () => {
        const value = b.dataset[attr]!;
        highlight(value);
        onPick(value);
      });
    }
    return highlight;
  }

  bindSeg('shapeSeg', 'shape', (value) => {
    state.shape = value as ShapeId;
    updateNote();
  });
  bindSeg('drawSeg', 'draw', (value) => {
    state.drawMode = value as DrawMode;
  });
  bindSeg('orderSeg', 'order', (value) => {
    state.order = value as OrderMode;
    updateNote();
  });
  const syncProjSeg = bindSeg('projSeg', 'proj', (value) => {
    state.projection = value as ProjectionMode;
    updateNote();
  });

  sliders.yaw.addEventListener('input', () => {
    state.yaw = Number(sliders.yaw.value);
    velYaw = 0;
    outs.yaw.value = `${Math.round(state.yaw)}°`;
  });
  sliders.pitch.addEventListener('input', () => {
    state.pitch = Number(sliders.pitch.value);
    velPitch = 0;
    outs.pitch.value = `${Math.round(state.pitch)}°`;
  });
  sliders.roll.addEventListener('input', () => {
    state.roll = Number(sliders.roll.value);
    outs.roll.value = `${Math.round(state.roll)}°`;
  });
  sliders.fov.addEventListener('input', () => {
    state.fovDeg = Number(sliders.fov.value);
    outs.fov.value = `${state.fovDeg}°`;
  });
  sliders.dist.addEventListener('input', () => {
    state.camDist = Number(sliders.dist.value);
    outs.dist.value = state.camDist.toFixed(1);
  });

  const bindCheck = (id: string, apply: (checked: boolean) => void): void => {
    const box = el<HTMLInputElement>(id);
    box.addEventListener('change', () => apply(box.checked));
  };
  bindCheck('chkBackface', (v) => {
    state.backfaceCulling = v;
    updateNote();
  });
  bindCheck('chkSpin', (v) => {
    state.autoSpin = v;
  });
  bindCheck('chkAxes', (v) => {
    state.showAxes = v;
  });
  bindCheck('chkLabels', (v) => {
    state.showFaceLabels = v;
  });
  bindCheck('chkHidden', (v) => {
    state.showHiddenEdges = v;
  });

  el<HTMLButtonElement>('b-reset').addEventListener('click', () => {
    state.yaw = DEFAULTS.yaw;
    state.pitch = DEFAULTS.pitch;
    state.roll = DEFAULTS.roll;
    state.fovDeg = DEFAULTS.fovDeg;
    state.camDist = DEFAULTS.camDist;
    velYaw = velPitch = 0;
    syncAngleControls();
    syncCameraControls();
  });

  el<HTMLButtonElement>('b-iso').addEventListener('click', () => {
    // 正轴测（等轴测）：yaw=45°，pitch=atan(1/√2)≈35.264°，正交投影下三根坐标轴投影等长。
    state.yaw = 45;
    state.pitch = 35.264;
    state.roll = 0;
    state.projection = 'ortho';
    velYaw = velPitch = 0;
    syncProjSeg('ortho');
    syncAngleControls();
    updateNote();
  });

  // 拖拽旋转 + 松手惯性：角速度按 exp(-k·dt) 衰减，与屏幕刷新率无关。
  canvas.addEventListener('pointerdown', (ev) => {
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    lastMoveTime = performance.now();
    velYaw = 0;
    velPitch = 0;
    canvas.setPointerCapture(ev.pointerId);
    canvas.focus({ preventScroll: true });
  });

  canvas.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const now = performance.now();
    const dt = Math.max(0.004, (now - lastMoveTime) / 1000);
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    const dyaw = dx * 0.42;
    const dpitch = dy * 0.42;
    state.yaw = wrapDeg(state.yaw + dyaw);
    state.pitch = wrapDeg(state.pitch + dpitch);
    velYaw = 0.65 * (dyaw / dt) + 0.35 * velYaw;
    velPitch = 0.65 * (dpitch / dt) + 0.35 * velPitch;
    lastX = ev.clientX;
    lastY = ev.clientY;
    lastMoveTime = now;
    syncAngleControls();
  });

  const endDrag = (ev: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    // 停住超过 90ms 再松手，不保留之前的甩动速度。
    if (performance.now() - lastMoveTime > 90) velYaw = velPitch = 0;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      state.camDist = Math.min(14, Math.max(3.5, state.camDist + ev.deltaY * 0.006));
      sliders.dist.value = String(state.camDist);
      outs.dist.value = state.camDist.toFixed(1);
    },
    { passive: false },
  );

  canvas.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 15 : 5;
    if (ev.key === 'ArrowLeft') state.yaw = wrapDeg(state.yaw - step);
    else if (ev.key === 'ArrowRight') state.yaw = wrapDeg(state.yaw + step);
    else if (ev.key === 'ArrowUp') state.pitch = wrapDeg(state.pitch - step);
    else if (ev.key === 'ArrowDown') state.pitch = wrapDeg(state.pitch + step);
    else return;
    ev.preventDefault();
    velYaw = velPitch = 0;
    syncAngleControls();
  });

  // 画布尺寸跟随容器与 DPR；限制总像素数，保证软件 Z-buffer 在高分屏也有稳定帧率。
  let cssW = 800;
  let cssH = 560;
  const resizeCanvas = (): void => {
    const rect = wrap.getBoundingClientRect();
    cssW = Math.max(240, rect.width);
    cssH = Math.max(220, rect.height);
    let scale = Math.min(window.devicePixelRatio || 1, 2);
    if (cssW * cssH * scale * scale > 2_400_000) {
      scale = Math.sqrt(2_400_000 / (cssW * cssH));
    }
    canvas.width = Math.max(1, Math.round(cssW * scale));
    canvas.height = Math.max(1, Math.round(cssH * scale));
  };
  resizeCanvas();
  const ro = new ResizeObserver(resizeCanvas);
  ro.observe(wrap);

  function updateNote(): void {
    const mesh = getMesh(state.shape);
    const parts: string[] = [];
    if (state.order === 'none') {
      parts.push(state.backfaceCulling ? '当前「仅背面剔除、不排序」：正面按面表原顺序直接覆盖绘制。' : '当前「不剔背面、不排序」：正反两面全部按原始顺序绘制。');
    } else if (state.order === 'painter') {
      parts.push('当前「画家算法」：先按面中心深度从远到近排序，远的先画、近的后画并覆盖。');
    } else {
      parts.push('当前「软件 Z-buffer」：把每个三角形光栅化到像素缓冲，每个像素比较 NDC 深度，只让更靠近相机者落笔。');
    }
    if (state.projection === 'ortho') parts.push('正交投影下视线互相平行，透视的近大远小消失。');
    if ((mesh.id === 'torus' || mesh.id === 'cross') && state.order !== 'zbuffer' && state.drawMode !== 'wire') {
      parts.push(`⚠ 注意：${mesh.note} 切到「Z-buffer」可直接对照。`);
    } else {
      parts.push(mesh.note);
    }
    el<HTMLElement>('modeNote').textContent = parts.join(' ');
  }


  const stVerts = el<HTMLElement>('st-verts');
  const stFaces = el<HTMLElement>('st-faces');
  const stCulled = el<HTMLElement>('st-culled');
  const stMs = el<HTMLElement>('st-ms');
  const matPre = {
    model: el<HTMLPreElement>('matM'),
    view: el<HTMLPreElement>('matV'),
    proj: el<HTMLPreElement>('matP'),
    mvp: el<HTMLPreElement>('matMVP'),
  };

  const formatMat4 = (m: ArrayLike<number>): string => {
    const lines: string[] = [];
    for (let row = 0; row < 4; row++) {
      const cells: string[] = [];
      for (let col = 0; col < 4; col++) cells.push(m[col * 4 + row]!.toFixed(3).padStart(8));
      lines.push(cells.join(' '));
    }
    return lines.join('\n');
  };

  let raf = 0;
  let lastFrame = performance.now();
  let lastHudUpdate = 0;
  let disposed = false;

  const tick = (now: number): void => {
    if (disposed) return;
    // 切标签页回来时 dt 可能几十秒，封顶避免姿态瞬移。
    const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;

    if (!dragging) {
      let changed = false;
      if (state.autoSpin) {
        state.yaw = wrapDeg(state.yaw + 26 * dt);
        changed = true;
      }
      if (Math.abs(velYaw) > 0.2 || Math.abs(velPitch) > 0.2) {
        state.yaw = wrapDeg(state.yaw + velYaw * dt);
        state.pitch = wrapDeg(state.pitch + velPitch * dt);
        const decay = Math.exp(-4.2 * dt);
        velYaw *= decay;
        velPitch *= decay;
        changed = true;
      }
      if (changed) syncAngleControls();
    }

    const params: RenderParams = {
      shape: state.shape,
      yaw: state.yaw,
      pitch: state.pitch,
      roll: state.roll,
      projection: state.projection,
      fovDeg: state.fovDeg,
      camDist: state.camDist,
      order: state.order,
      backfaceCulling: state.backfaceCulling,
      drawMode: state.drawMode,
      showAxes: state.showAxes,
      showFaceLabels: state.showFaceLabels,
      showHiddenEdges: state.showHiddenEdges,
    };
    const stats = renderScene(ctx, params, cssW, cssH);

    if (now - lastHudUpdate > 90) {
      lastHudUpdate = now;
      stVerts.textContent = String(stats.vertexCount);
      stFaces.textContent = `${stats.visibleCount} / ${stats.faceCount}`;
      stCulled.textContent = String(stats.culledCount);
      stMs.textContent = `${stats.frameMs.toFixed(1)} ms`;
      matPre.model.textContent = formatMat4(stats.model);
      matPre.view.textContent = formatMat4(stats.view);
      matPre.proj.textContent = formatMat4(stats.proj);
      matPre.mvp.textContent = formatMat4(stats.mvp);
    }
    raf = requestAnimationFrame(tick);
  };

  syncAngleControls();
  syncCameraControls();
  updateNote();
  raf = requestAnimationFrame(tick);

  return {
    refresh(): void {
      refreshPalette();
    },
    dispose(): void {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
    },
  };
}
