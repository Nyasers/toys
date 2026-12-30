// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * main.ts —— 装配与主循环。
 *
 * DOM 由 app.tsx 一次性渲染（元素 id 即契约），这里接管状态、事件、网格缓存
 * 与唯一的 requestAnimationFrame 循环。主题变化时只重读一次色板并重绘。
 */

import {
  buildBezierMesh,
  buildIcoMesh,
  buildUvMesh,
  checkEquivalence,
  icoLevelForSeg,
  type Mesh,
} from './geometry';
import { refreshPalette } from './palette';
import { Scene, type DrawMode } from './scene';

type Algo = 'bezier' | 'uv' | 'ico';

interface AppState {
  algo: Algo;
  seg: number;
  speed: number; // 圈/秒
  drawMode: DrawMode;
  showControl: boolean;
  paused: boolean;
  yaw: number;
  pitch: number;
}

export interface BezierSphereHandle {
  refresh: () => void;
  dispose: () => void;
}

const ALGO_LABEL: Record<Algo, string> = {
  bezier: 'Bezier 曲面球',
  uv: '经纬 UV 球',
  ico: '二十面体细分球',
};

const ALGO_DESC: Record<Algo, string> = {
  bezier: '6 片双三次 Bezier 曲面（每片 4×4 控制点）拼合，de Casteljau 求值，相邻片共享边界控制点。',
  uv: '经纬线参数化直接采样。两极经线汇聚，三角形向极点急剧收窄，极点行出现重合顶点。',
  ico: '从正二十面体的 20 个全等三角形出发，每边取中点并投影回球面，逐次四分细分，无特例极点。',
};

function must<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`页面缺少 #${id}`);
  return el as T;
}

export function mountBezierSphere(): BezierSphereHandle {
  try {
    return main();
  } catch (err) {
    const fatal = document.getElementById('fatal');
    const msg = err instanceof Error ? err.message : String(err);
    if (fatal) {
      fatal.hidden = false;
      const p = document.getElementById('fatalText');
      if (p) p.textContent = msg;
    }
    console.error('[bezier-sphere]', err);
    return { refresh: () => {}, dispose: () => {} };
  }
}

function main(): BezierSphereHandle {
  refreshPalette();
  const maxDiff = checkEquivalence();
  console.info(`[bezier-sphere] de Casteljau 与 Bernstein 展开最大差值：${maxDiff.toExponential(2)}`);

  const canvas = must<HTMLCanvasElement>('cv');
  const scene = new Scene(canvas);
  const abort = new AbortController();
  const { signal } = abort;

  const state: AppState = {
    algo: 'bezier',
    seg: 8,
    speed: 0.12,
    drawMode: 'both',
    showControl: false,
    paused: false,
    yaw: 0.62,
    pitch: 0.42,
  };

  let mesh: Mesh = buildBezierMesh(state.seg);

  const rebuildMesh = (): void => {
    mesh =
      state.algo === 'bezier'
        ? buildBezierMesh(state.seg)
        : state.algo === 'uv'
          ? buildUvMesh(state.seg)
          : buildIcoMesh(icoLevelForSeg(state.seg));
  };

  const draw = (): void => {
    scene.draw(mesh, {
      yaw: state.yaw,
      pitch: state.pitch,
      drawMode: state.drawMode,
      showControl: state.showControl && state.algo === 'bezier',
    });
  };

  const reflectUi = (): void => {
    must('v-seg').textContent =
      state.algo === 'ico' ? `${state.seg}（细分 ${icoLevelForSeg(state.seg)} 层）` : `${state.seg}`;
    must('v-speed').textContent = `${state.speed.toFixed(2)} 圈/秒`;

    for (const algo of ['bezier', 'uv', 'ico'] as const) {
      const btn = must<HTMLButtonElement>(`algo-${algo}`);
      btn.classList.toggle('on', state.algo === algo);
      btn.setAttribute('aria-pressed', String(state.algo === algo));
    }
    document.querySelectorAll<HTMLButtonElement>('[data-draw]').forEach((btn) => {
      const on = btn.dataset['draw'] === state.drawMode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });

    const ctrlBtn = must<HTMLButtonElement>('b-ctrl');
    const ctrlOn = state.showControl && state.algo === 'bezier';
    ctrlBtn.classList.toggle('on', ctrlOn);
    ctrlBtn.disabled = state.algo !== 'bezier';
    ctrlBtn.setAttribute('aria-pressed', String(ctrlOn));

    const pauseBtn = must<HTMLButtonElement>('b-pause');
    pauseBtn.textContent = state.paused ? '继续' : '暂停';
    pauseBtn.classList.toggle('on', state.paused);

    must('ro-tris').textContent = String(mesh.triangles.length);
    must('ro-verts').textContent = String(mesh.positions.length);
    must('ro-err').textContent =
      state.algo === 'bezier'
        ? `${(mesh.radialError * 100).toFixed(3)}%（曲面片固有逼近误差）`
        : '0（顶点在球面上，误差在弦内）';
    must('ro-desc').textContent = ALGO_DESC[state.algo];
    must('stage-badge').textContent = `${ALGO_LABEL[state.algo]} · ${mesh.triangles.length} 面`;
  };

  const updateParams = (patch: Partial<AppState>): void => {
    const prevAlgo = state.algo;
    const prevSeg = state.seg;
    Object.assign(state, patch);
    if (state.algo !== prevAlgo || state.seg !== prevSeg) rebuildMesh();
    reflectUi();
    draw();
  };

  // 控件事件
  for (const algo of ['bezier', 'uv', 'ico'] as const) {
    must(`algo-${algo}`).addEventListener('click', () => updateParams({ algo }), { signal });
  }
  document.querySelectorAll<HTMLButtonElement>('[data-draw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset['draw'];
      if (mode === 'both' || mode === 'fill' || mode === 'wire') updateParams({ drawMode: mode });
    }, { signal });
  });

  must<HTMLInputElement>('s-seg').addEventListener('input', (e) => {
    const value = Number((e.currentTarget as HTMLInputElement).value);
    updateParams({ seg: value });
  }, { signal });

  must<HTMLInputElement>('s-speed').addEventListener('input', (e) => {
    const value = Number((e.currentTarget as HTMLInputElement).value);
    updateParams({ speed: value });
  }, { signal });

  must('b-ctrl').addEventListener('click', () => {
    updateParams({ showControl: !state.showControl });
  }, { signal });
  must('b-pause').addEventListener('click', () => {
    updateParams({ paused: !state.paused });
  }, { signal });
  must('b-reset').addEventListener('click', () => {
    updateParams({ yaw: 0.62, pitch: 0.42 });
  }, { signal });

  /* ---- 拖拽旋转：用位移增量 dx/dy，不用 atan2，避免跨 ±π 跳变 ---- */
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('grabbing');
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  }, { signal });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.yaw += dx * 0.0085;
    // 俯仰角限制在 ±83° 内，避免翻过极点时画面上下颠倒
    state.pitch = Math.max(-1.45, Math.min(1.45, state.pitch + dy * 0.0085));
    draw();
  }, { signal });

  const endDrag = (): void => {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove('grabbing');
  };
  canvas.addEventListener('pointerup', endDrag, { signal });
  canvas.addEventListener('pointercancel', endDrag, { signal });

  const resize = (): void => {
    scene.resize();
    draw();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas.parentElement ?? canvas);

  /* ---- 主循环 ---- */
  let last = 0;
  let disposed = false;
  let rafId = 0;
  const frame = (now: number): void => {
    if (disposed) return;
    if (!last) last = now;
    // 切回标签页时 dt 可能高达几十秒，截断防止球体瞬间飞转
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (!state.paused && !dragging && state.speed !== 0) {
      state.yaw = (state.yaw + state.speed * 2 * Math.PI * dt) % (Math.PI * 2);
      draw();
    }
    rafId = requestAnimationFrame(frame);
  };

  reflectUi();
  resize();
  rafId = requestAnimationFrame(frame);

  return {
    refresh: () => {
      refreshPalette();
      draw();
    },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      abort.abort();
      ro.disconnect();
    },
  };
}
