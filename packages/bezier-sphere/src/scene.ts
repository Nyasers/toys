// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * scene.ts —— Canvas 2D 渲染：旋转、透视投影、背面剔除、画家算法排序。
 *
 * 所有几何在 build*Mesh 里已经算成单位球模型空间坐标；每帧只做刚体旋转与投影，
 * 不重新求 Bezier。法向用顶点法向的均值做光照，因此低细分下也能看出平滑趋势。
 */

import type { Mesh, Vec3 } from './geometry';
import { getPalette, shadedColor } from './palette';

export type DrawMode = 'both' | 'fill' | 'wire';

export interface SceneParams {
  yaw: number;
  pitch: number;
  drawMode: DrawMode;
  showControl: boolean;
}

/** 相机位置（模型空间绕原点旋转后，相机位于 +Z 方向 camDist 处看向原点）。 */
const CAM_DIST = 4.2;
/** 主光方向（视图空间，指向光源）。 */
const LIGHT: Vec3 = (() => {
  const x = -0.42, y = 0.62, z = 0.66;
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
})();

interface ProjectedTri {
  i0: number;
  i1: number;
  i2: number;
  depth: number;
  light: number;
  group: number;
}

/** 每个网格缓存一份去重后的无向边列表（下标对），避免共享边被描两遍颜色加深。 */
const edgeCache = new WeakMap<Mesh, Array<readonly [number, number]>>();

function getMeshEdges(mesh: Mesh): Array<readonly [number, number]> {
  const hit = edgeCache.get(mesh);
  if (hit) return hit;
  const seen = new Set<string>();
  const out: Array<readonly [number, number]> = [];
  for (const [a, b, c] of mesh.triangles) {
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
      const lo = Math.min(p, q), hi = Math.max(p, q);
      const key = `${lo}:${hi}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([lo, hi]);
    }
  }
  edgeCache.set(mesh, out);
  return out;
}

export class Scene {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D');
    this.ctx = ctx;
    this.resize();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssW = Math.max(1, rect.width);
    this.cssH = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.cssW * dpr);
    this.canvas.height = Math.round(this.cssH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(mesh: Mesh, params: SceneParams): void {
    const { ctx, cssW, cssH } = this;
    const pal = getPalette();

    // 背景：用卡片底色铺满，与边框里的卡片融为一体
    ctx.fillStyle = pal.cardCss;
    ctx.fillRect(0, 0, cssW, cssH);

    const cy = Math.cos(params.yaw), sy = Math.sin(params.yaw);
    const cp = Math.cos(params.pitch), sp = Math.sin(params.pitch);

    // 旋转矩阵 R = Rx(pitch) · Ry(yaw)：先绕竖直 Y 轴转 yaw，再绕 X 轴俯仰 pitch
    const rotate = (p: Vec3): [number, number, number] => {
      const x1 = cy * p[0] + sy * p[2];
      const y1 = p[1];
      const z1 = -sy * p[0] + cy * p[2];
      const y2 = cp * y1 - sp * z1;
      const z2 = sp * y1 + cp * z1;
      return [x1, y2, z2];
    };

    // 焦距比例：透视除法 k = scale / (CAM_DIST - z)，取 scale = 0.41·min·(CAM_DIST - 1)，
    // 使 z = 1 的近极点 k = 0.41·min，半径 1 的球直径约占画面 82% 高度。
    const scale = Math.min(cssW, cssH) * 0.41 * (CAM_DIST - 1);
    const project = (r: readonly [number, number, number]): [number, number] => {
      const k = scale / (CAM_DIST - r[2]);
      return [cssW / 2 + r[0] * k, cssH / 2 - r[1] * k];
    };

    const n = mesh.positions.length;
    const rot: Array<[number, number, number]> = new Array(n);
    const scr: Array<[number, number]> = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = rotate(mesh.positions[i]);
      rot[i] = r;
      scr[i] = project(r);
    }

    // 只收集朝向相机的三角形：凸球面上 dot(面法向, 相机位置 - 面心) > 0 即可见
    const visible: ProjectedTri[] = [];
    for (let t = 0; t < mesh.triangles.length; t++) {
      const [i0, i1, i2] = mesh.triangles[t];
      const r0 = rot[i0], r1 = rot[i1], r2 = rot[i2];
      const ux = r1[0] - r0[0], uy = r1[1] - r0[1], uz = r1[2] - r0[2];
      const vx = r2[0] - r0[0], vy = r2[1] - r0[1], vz = r2[2] - r0[2];
      const fnx = uy * vz - uz * vy;
      const fny = uz * vx - ux * vz;
      const fnz = ux * vy - uy * vx;
      const cx = (r0[0] + r1[0] + r2[0]) / 3;
      const cyy = (r0[1] + r1[1] + r2[1]) / 3;
      const cz = (r0[2] + r1[2] + r2[2]) / 3;
      // 视线方向（面心指向相机）
      const toCamX = -cx, toCamY = -cyy, toCamZ = CAM_DIST - cz;
      if (fnx * toCamX + fny * toCamY + fnz * toCamZ <= 0) continue;

      // 光照用法向均值（平滑着色），保证片内过渡平顺
      const n0 = mesh.normals[i0], n1 = mesh.normals[i1], n2 = mesh.normals[i2];
      const mn = rotate([
        (n0[0] + n1[0] + n2[0]) / 3,
        (n0[1] + n1[1] + n2[1]) / 3,
        (n0[2] + n1[2] + n2[2]) / 3,
      ]);
      const ml = Math.hypot(mn[0], mn[1], mn[2]) || 1;
      const diff = Math.max(0, (mn[0] * LIGHT[0] + mn[1] * LIGHT[1] + mn[2] * LIGHT[2]) / ml);

      visible.push({
        i0,
        i1,
        i2,
        depth: cz,
        light: 0.34 + 0.82 * diff,
        group: mesh.groups[t],
      });
    }

    // 画家算法：Canvas 2D 无深度缓冲，离相机远的（z 小）先画
    visible.sort((a, b) => a.depth - b.depth);

    const wantFill = params.drawMode !== 'wire';
    const wantWire = params.drawMode !== 'fill';
    ctx.lineJoin = 'round';

    if (wantFill) {
      ctx.lineWidth = 0.8; // 用同色描边填平相邻三角形抗锯齿缝隙
      for (const tri of visible) {
        const [x0, y0] = scr[tri.i0];
        const [x1, y1] = scr[tri.i1];
        const [x2, y2] = scr[tri.i2];
        const color = shadedColor(tri.group, tri.light);
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    if (wantWire) {
      // 只画至少属于一个可见面的边，每条边全程只 stroke 一次
      const visibleEdges = new Set<string>();
      for (const tri of visible) {
        for (const [p, q] of [[tri.i0, tri.i1], [tri.i1, tri.i2], [tri.i2, tri.i0]] as const) {
          visibleEdges.add(`${Math.min(p, q)}:${Math.max(p, q)}`);
        }
      }
      ctx.strokeStyle = wantFill ? pal.wireCss : pal.wireStrongCss;
      ctx.lineWidth = wantFill ? 0.75 : 1;
      ctx.beginPath();
      for (const [a, b] of getMeshEdges(mesh)) {
        if (!visibleEdges.has(`${a}:${b}`)) continue;
        ctx.moveTo(scr[a][0], scr[a][1]);
        ctx.lineTo(scr[b][0], scr[b][1]);
      }
      ctx.stroke();
    }

    if (params.showControl && mesh.controlPoints.length > 0) {
      this.drawControlNet(mesh.controlPoints, mesh.controlEdges, rotate, project);
    }
  }

  private drawControlNet(
    points: readonly Vec3[],
    edges: ReadonlyArray<readonly [number, number]>,
    rotate: (p: Vec3) => [number, number, number],
    project: (r: readonly [number, number, number]) => [number, number],
  ): void {
    const { ctx } = this;
    const pal = getPalette();
    const rotPts = points.map(rotate);
    const scrPts = rotPts.map(project);

    // 按控制点平均深度把线分远近两批：背面淡、正面实，减少空间误读
    const drawBatch = (near: boolean): void => {
      ctx.strokeStyle = pal.controlLineCss;
      ctx.globalAlpha = near ? 0.9 : 0.28;
      ctx.lineWidth = near ? 1.1 : 0.9;
      ctx.beginPath();
      for (const [a, b] of edges) {
        if ((rotPts[a][2] + rotPts[b][2]) / 2 >= -0.05 !== near) continue;
        ctx.moveTo(scrPts[a][0], scrPts[a][1]);
        ctx.lineTo(scrPts[b][0], scrPts[b][1]);
      }
      ctx.stroke();
    };
    drawBatch(false);

    // 远侧控制点先画，近侧后画并带白/底色描边
    const order = rotPts.map((r, i) => ({ i, z: r[2] })).sort((a, b) => a.z - b.z);
    for (const { i, z } of order) {
      const near = z >= -0.05;
      ctx.beginPath();
      ctx.arc(scrPts[i][0], scrPts[i][1], near ? 3.2 : 2.4, 0, Math.PI * 2);
      ctx.fillStyle = near ? pal.controlPointCss : pal.controlFarCss;
      ctx.globalAlpha = near ? 1 : 0.55;
      ctx.fill();
      if (near) {
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 1;
        ctx.strokeStyle = pal.cardCss;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
}
