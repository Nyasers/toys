// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * renderer.ts —— 三维管线的完整落地与三种消隐方案的 Canvas 2D 实现。
 *
 * 每个顶点走一遍显式的四级变换：
 *   p_world = M · p_model        （模型变换：绕 Y/X/Z 的欧拉旋转）
 *   p_view  = V · p_world        （视图变换：lookAt 把相机摆到 (0,0,camDist)）
 *   p_clip  = P · p_view         （投影变换：透视或正交 4×4 矩阵）
 *   p_ndc   = p_clip.xyz / w     （透视除法；正交矩阵的 w 恒为 1，是同一套代码）
 *   (sx,sy) = viewport(p_ndc)    （视口映射：NDC [-1,1] → 画布像素，Y 轴翻转）
 *
 * 消隐拆成两个独立开关，方便课堂对照：
 *   1. 背面剔除：法线与「面指向视线的向量」点积 > 0 才留下；
 *   2. 深度处理：不排序（原面序）/ 画家算法（按面中心深度远→近）/ Z-buffer（逐像素深度缓冲）。
 */

import { getMesh, type Mesh, type ShapeId } from './geometry';
import { faceBaseRgb, getColors, shadeRgb } from './palette';
import {
  dot,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  mat4RotationX,
  mat4RotationY,
  mat4RotationZ,
  normalize,
  scaleVec,
  transformDir,
  transformPoint,
  type Mat4,
  type Vec3,
} from './math';

export type OrderMode = 'none' | 'painter' | 'zbuffer';
export type DrawMode = 'fill' | 'wire' | 'hybrid';
export type ProjectionMode = 'perspective' | 'ortho';

export interface RenderParams {
  shape: ShapeId;
  yaw: number;
  pitch: number;
  roll: number;
  projection: ProjectionMode;
  fovDeg: number;
  camDist: number;
  order: OrderMode;
  backfaceCulling: boolean;
  drawMode: DrawMode;
  showAxes: boolean;
  showFaceLabels: boolean;
  showHiddenEdges: boolean;
}

export interface FrameStats {
  vertexCount: number;
  faceCount: number;
  visibleCount: number;
  culledCount: number;
  trianglesRasterized: number;
  frameMs: number;
  model: Mat4;
  view: Mat4;
  proj: Mat4;
  mvp: Mat4;
}

interface ProjectedVertex {
  sx: number;
  sy: number;
  /** NDC 深度（[-1,1]，越小越靠近相机）。它在屏幕空间是线性的，可直接做 Z-buffer 插值。 */
  ndcZ: number;
  viewZ: number;
  valid: boolean;
}

interface PreparedFace {
  index: number;
  indices: number[];
  pts: ProjectedVertex[];
  centerView: Vec3;
  frontFacing: boolean;
  shadeCss: string;
  shadeRgb: { r: number; g: number; b: number };
}

const NEAR = 0.6;
const FAR = 100;
const DEG = Math.PI / 180;

/** Z-buffer 像素缓冲按需扩容复用，避免每帧 new 大块 TypedArray。 */
let zBuf = new Float32Array(0);
let pixelBuf: ImageData | null = null;

function ensureZBuffer(devW: number, devH: number): { depth: Float32Array; image: ImageData } {
  if (!pixelBuf || pixelBuf.width !== devW || pixelBuf.height !== devH) {
    pixelBuf = new ImageData(devW, devH);
    zBuf = new Float32Array(devW * devH);
  }
  return { depth: zBuf, image: pixelBuf };
}

/** 三角形光栅化：在屏幕空间按重心坐标插值 NDC 深度（ndcZ 屏幕空间线性，无需再做透视校正）。 */
function rasterTriangle(
  depth: Float32Array,
  data: Uint8ClampedArray,
  devW: number,
  devH: number,
  a: ProjectedVertex,
  b: ProjectedVertex,
  c: ProjectedVertex,
  scale: number,
  color: { r: number; g: number; b: number },
): void {
  const x0 = a.sx * scale;
  const y0 = a.sy * scale;
  const z0 = a.ndcZ;
  const x1 = b.sx * scale;
  const y1 = b.sy * scale;
  const z1 = b.ndcZ;
  const x2 = c.sx * scale;
  const y2 = c.sy * scale;
  const z2 = c.ndcZ;

  const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(denom) < 1e-6) return;
  const inv = 1 / denom;

  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(devW - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(devH - 1, Math.ceil(Math.max(y0, y1, y2)));

  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    let idx = y * devW + minX;
    for (let x = minX; x <= maxX; x++, idx++) {
      const px = x + 0.5;
      const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) * inv;
      if (w0 < 0) continue;
      const w1 = ((y2 - y0) * (px - x0) + (x0 - x2) * (py - y0)) * inv;
      if (w1 < 0) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-4) continue;
      const z = w0 * z0 + w1 * z1 + w2 * z2;
      if (z < depth[idx]!) {
        depth[idx] = z;
        const p4 = idx * 4;
        data[p4] = color.r;
        data[p4 + 1] = color.g;
        data[p4 + 2] = color.b;
        data[p4 + 3] = 255;
      }
    }
  }
}

/** Z-buffer 模式下的线段深度测试：沿屏幕线段逐像素查表，把可见连续段描出来（隐藏线消除）。 */
function traceDepthTestedLine(
  ctx: CanvasRenderingContext2D,
  depth: Float32Array,
  devW: number,
  devH: number,
  a: ProjectedVertex,
  b: ProjectedVertex,
  scale: number,
  bias: number,
): void {
  const ax = a.sx * scale;
  const ay = a.sy * scale;
  const bx = b.sx * scale;
  const by = b.sy * scale;
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
  let penDown = false;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const z = a.ndcZ + (b.ndcZ - a.ndcZ) * t - bias;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const inside = ix >= 0 && ix < devW && iy >= 0 && iy < devH;
    // 线段落在自己面的像素上时 z ≈ 缓冲值；容差 bias 吸收光栅化采样偏移。
    const visible = inside ? z <= depth[iy * devW + ix]! + 0.004 : true;
    if (visible && !penDown) {
      ctx.moveTo(x / scale, y / scale);
      penDown = true;
    } else if (!visible) {
      penDown = false;
    } else if (visible) {
      ctx.lineTo(x / scale, y / scale);
    }
  }
}

export function renderScene(ctx: CanvasRenderingContext2D, params: RenderParams, cssW: number, cssH: number): FrameStats {
  const t0 = performance.now();
  const colors = getColors();
  const mesh: Mesh = getMesh(params.shape);

  // 1) 模型矩阵：列向量约定 M = Ry(yaw) · Rx(pitch) · Rz(roll)，顶点先转 roll、再 pitch、最后 yaw。
  const model = mat4Multiply(
    mat4RotationY(params.yaw * DEG),
    mat4Multiply(mat4RotationX(params.pitch * DEG), mat4RotationZ(params.roll * DEG)),
  );
  // 2) 视图矩阵：相机放在 +Z 轴 camDist 处看向原点，上方向为 +Y；视图空间里相机位于原点朝 -Z 看。
  const view = mat4LookAt([0, 0, params.camDist], [0, 0, 0], [0, 1, 0]);
  // 3) 投影矩阵：正交模式的取景半高取 camDist·tan(fov/2)，让「透视 ↔ 正交」切换时物体大小接近，只改变近大远小。
  const aspect = cssW / Math.max(1, cssH);
  const fovRad = params.fovDeg * DEG;
  const proj =
    params.projection === 'perspective'
      ? mat4Perspective(fovRad, aspect, NEAR, FAR)
      : mat4Ortho(params.camDist * Math.tan(fovRad / 2), aspect, NEAR, FAR);
  // 合并矩阵 MVP 仅用于面板展示与核对：M·V·P 分开乘与一次性乘 MVP 数值等价。
  const mv = mat4Multiply(view, model);
  const mvp = mat4Multiply(proj, mv);

  const canvas = ctx.canvas;
  const scale = canvas.width / Math.max(1, cssW);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = colors.backgroundCss;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineJoin = 'round';

  // 顶点只变换一次，缓存模型→视图→裁剪→NDC→屏幕的结果供面片与边复用。
  const worldVerts: Vec3[] = [];
  const viewVerts: Vec3[] = [];
  const projVerts: ProjectedVertex[] = [];
  for (const v of mesh.vertices) {
    const w4 = transformPoint(model, v);
    const w: Vec3 = [w4[0], w4[1], w4[2]];
    worldVerts.push(w);
    const e = transformPoint(view, w);
    const eye: Vec3 = [e[0], e[1], e[2]];
    viewVerts.push(eye);
    const c = transformPoint(proj, eye);
    const cw = c[3];
    const valid = cw > NEAR * 0.5;
    const invW = valid ? 1 / cw : 0;
    const ndcX = c[0] * invW;
    const ndcY = c[1] * invW;
    const ndcZ = c[2] * invW;
    projVerts.push({
      sx: (ndcX * 0.5 + 0.5) * cssW,
      sy: (1 - (ndcY * 0.5 + 0.5)) * cssH,
      ndcZ,
      viewZ: eye[2],
      valid,
    });
  }

  const lightDir: Vec3 = normalize([-0.42, 0.68, 0.75]);
  const prepared: PreparedFace[] = [];
  let culledCount = 0;

  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const face = mesh.faces[fi]!;
    const pts = face.indices.map((i) => projVerts[i]!);
    if (pts.some((p) => !p.valid)) {
      culledCount++;
      continue;
    }
    // 面中心（视图空间）与面法线（随 MV 变换；本实验只做刚体旋转与等比缩放，可直接乘左上 3×3）
    const center: Vec3 = [0, 0, 0];
    for (const vi of face.indices) {
      const v = viewVerts[vi]!;
      center[0] += v[0] / face.indices.length;
      center[1] += v[1] / face.indices.length;
      center[2] += v[2] / face.indices.length;
    }
    const nView = normalize(transformDir(mv, face.normal));
    // 背面剔除：视线方向取「面中心指向相机」。透视下相机在视图原点 → -center；正交下视线平行 → (0,0,1)。
    const toEye: Vec3 = params.projection === 'perspective' ? normalize(scaleVec(center, -1)) : [0, 0, 1];
    const facing = dot(nView, toEye) > 0;
    if (params.backfaceCulling && !facing) {
      culledCount++;
      continue;
    }

    const ndotl = Math.max(0, dot(nView, lightDir));
    const factor = 0.36 + 0.76 * ndotl;
    const shaded = shadeRgb(faceBaseRgb(face.tint), factor);
    prepared.push({
      index: fi,
      indices: face.indices,
      pts,
      centerView: center,
      frontFacing: facing,
      shadeCss: shaded.css,
      shadeRgb: { r: shaded.r, g: shaded.g, b: shaded.b },
    });
  }

  let trianglesRasterized = 0;
  let zDepth: Float32Array | null = null;

  if (params.order === 'zbuffer') {
    // Z-buffer：按真实设备像素逐点写入，putImageData 后画布像素即最终深度结果。
    const devW = canvas.width;
    const devH = canvas.height;
    const z = ensureZBuffer(devW, devH);
    zDepth = z.depth;
    z.depth.fill(Infinity);
    const data = z.image.data;
    const br = Math.round(colors.background.r * 255);
    const bg = Math.round(colors.background.g * 255);
    const bb = Math.round(colors.background.b * 255);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = br;
      data[i + 1] = bg;
      data[i + 2] = bb;
      data[i + 3] = 255;
    }
    for (const f of prepared) {
      for (let k = 1; k < f.indices.length - 1; k++) {
        rasterTriangle(z.depth, data, devW, devH, f.pts[0]!, f.pts[k]!, f.pts[k + 1]!, scale, f.shadeRgb);
        trianglesRasterized++;
      }
    }
    // 离屏 canvas 与主画布同尺寸，putImageData 不受当前 transform 影响。
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.putImageData(z.image, 0, 0);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  } else {
    const drawList = prepared.slice();
    if (params.order === 'painter') {
      // 视图空间相机朝 -Z 看：viewZ 越小越远，升序排 = 远的先画、近的后画（覆盖远的）。
      drawList.sort((a, b) => a.centerView[2] - b.centerView[2]);
    }
    // order === 'none'：保持网格面表的原始顺序，直观暴露「只剔背面但不排序」在凹体上的错序。
    if (params.drawMode !== 'wire') {
      for (const f of drawList) {
        ctx.beginPath();
        f.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.sx, p.sy) : ctx.lineTo(p.sx, p.sy)));
        ctx.closePath();
        ctx.fillStyle = f.shadeCss;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = colors.strokeOnFace;
        ctx.stroke();
      }
    }
  }

  // 边绘制：线框与混合模式画线；Z-buffer 下用缓冲做逐段深度测试，其它模式下按可见面归属淡化隐藏边。
  const shouldDrawEdges = params.drawMode !== 'fill';
  if (shouldDrawEdges) {
    if (zDepth) {
      ctx.strokeStyle = colors.text;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (const [ia, ib] of mesh.edges) {
        traceDepthTestedLine(ctx, zDepth, canvas.width, canvas.height, projVerts[ia]!, projVerts[ib]!, scale, 0.002);
      }
      ctx.stroke();
      if (params.showHiddenEdges && params.backfaceCulling) {
        ctx.save();
        ctx.strokeStyle = colors.faintLine;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        // 已被上面实线画过的可见段会重叠成淡线，这里只补「完全属于背面」的边作参考。
        const frontEdges = new Set<number>();
        for (const f of prepared) {
          for (let i = 0; i < f.indices.length; i++) {
            const a = f.indices[i]!;
            const b = f.indices[(i + 1) % f.indices.length]!;
            frontEdges.add(Math.min(a, b) * 100000 + Math.max(a, b));
          }
        }
        ctx.beginPath();
        for (let ei = 0; ei < mesh.edges.length; ei++) {
          const [ia, ib] = mesh.edges[ei]!;
          if (frontEdges.has(Math.min(ia, ib) * 100000 + Math.max(ia, ib))) continue;
          ctx.moveTo(projVerts[ia]!.sx, projVerts[ia]!.sy);
          ctx.lineTo(projVerts[ib]!.sx, projVerts[ib]!.sy);
        }
        ctx.stroke();
        ctx.restore();
      }
    } else {
      // 每条边被多少个「保留下来的面」共享：0 个说明它只出现在被剔掉的背面上。
      const edgeFrontCount = new Map<string, number>();
      for (const f of prepared) {
        for (let i = 0; i < f.indices.length; i++) {
          const a = f.indices[i]!;
          const b = f.indices[(i + 1) % f.indices.length]!;
          const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
          edgeFrontCount.set(key, (edgeFrontCount.get(key) ?? 0) + 1);
        }
      }
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = params.drawMode === 'wire' ? colors.text : colors.strokeOnFace;
      ctx.beginPath();
      for (const [ia, ib] of mesh.edges) {
        if (params.backfaceCulling && !edgeFrontCount.has(`${Math.min(ia, ib)}:${Math.max(ia, ib)}`)) continue;
        ctx.moveTo(projVerts[ia]!.sx, projVerts[ia]!.sy);
        ctx.lineTo(projVerts[ib]!.sx, projVerts[ib]!.sy);
      }
      ctx.stroke();

      if (params.showHiddenEdges && params.backfaceCulling) {
        ctx.save();
        ctx.strokeStyle = colors.faintLine;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        for (const [ia, ib] of mesh.edges) {
          if (edgeFrontCount.has(`${Math.min(ia, ib)}:${Math.max(ia, ib)}`)) continue;
          ctx.moveTo(projVerts[ia]!.sx, projVerts[ia]!.sy);
          ctx.lineTo(projVerts[ib]!.sx, projVerts[ib]!.sy);
        }
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 局部坐标轴：随模型矩阵 M 一起转，直观展示模型空间与屏幕空间的对应。
  if (params.showAxes) {
    const len = Math.max(1.6, mesh.radius * 1.18);
    const origin = projectOverlayPoint(mvp, [0, 0, 0], cssW, cssH);
    const tips: Array<{ dir: Vec3; label: string; color: string }> = [
      { dir: [len, 0, 0], label: 'X', color: colors.axisX },
      { dir: [0, len, 0], label: 'Y', color: colors.axisY },
      { dir: [0, 0, len], label: 'Z', color: colors.axisZ },
    ];
    if (origin && origin.valid) {
      for (const tip of tips) {
        const p = projectOverlayPoint(mvp, tip.dir, cssW, cssH);
        if (!p || !p.valid) continue;
        ctx.strokeStyle = tip.color;
        ctx.fillStyle = tip.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(origin.sx, origin.sy);
        ctx.lineTo(p.sx, p.sy);
        ctx.stroke();
        const ang = Math.atan2(p.sy - origin.sy, p.sx - origin.sx);
        ctx.beginPath();
        ctx.moveTo(p.sx, p.sy);
        ctx.lineTo(p.sx - 8 * Math.cos(ang - 0.4), p.sy - 8 * Math.sin(ang - 0.4));
        ctx.lineTo(p.sx - 8 * Math.cos(ang + 0.4), p.sy - 8 * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
        ctx.font = 'bold 13px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(tip.label, p.sx + 7 * Math.cos(ang) - 4, p.sy + 7 * Math.sin(ang) + 4);
      }
    }
  }

  if (params.showFaceLabels) {
    ctx.font = '11px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    for (const f of prepared) {
      let x = 0;
      let y = 0;
      for (const p of f.pts) {
        x += p.sx / f.pts.length;
        y += p.sy / f.pts.length;
      }
      ctx.lineWidth = 3;
      ctx.strokeStyle = colors.backgroundCss;
      ctx.strokeText(String(f.index), x, y + 4);
      ctx.fillStyle = colors.text;
      ctx.fillText(String(f.index), x, y + 4);
    }
    ctx.textAlign = 'start';
  }

  return {
    vertexCount: mesh.vertices.length,
    faceCount: mesh.faces.length,
    visibleCount: prepared.length,
    culledCount,
    trianglesRasterized,
    frameMs: performance.now() - t0,
    model,
    view,
    proj,
    mvp,
  };
}

function projectOverlayPoint(mvp: Mat4, p: Vec3, cssW: number, cssH: number): { sx: number; sy: number; valid: boolean } | null {
  const c = transformPoint(mvp, p);
  if (c[3] <= 0.05) return { sx: 0, sy: 0, valid: false };
  const inv = 1 / c[3];
  return {
    sx: (c[0] * inv * 0.5 + 0.5) * cssW,
    sy: (1 - (c[1] * inv * 0.5 + 0.5)) * cssH,
    valid: true,
  };
}
