// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * geometry.ts —— 模型空间几何体：顶点表 + 面表（顶点索引与局部法线）+ 去重边表。
 *
 * 这里只有顶点、拓扑和局部法线，不做任何旋转、相机或投影；
 * 同一个网格在每一帧只是被不同的模型矩阵变换，而不是每帧重建顶点。
 */

import { dot, mat4Multiply, mat4RotationY, mat4RotationZ, normalize, sub, transformPoint, type Mat4, type Vec3 } from './math';

export type ShapeId = 'cube' | 'tetrahedron' | 'octahedron' | 'torus' | 'cross';

export interface MeshFace {
  indices: number[];
  /** 模型空间单位外法线（已按绕序与朝向检查对齐）。 */
  normal: Vec3;
  /** 配色插值参数（0..1，在主题 accent 与 coral 之间取值），让色带连续或按部件分色。 */
  tint: number;
}

export interface Mesh {
  id: ShapeId;
  label: string;
  /** 几何层面的特点说明，用来提示当前消隐算法在哪些面上会失效。 */
  note: string;
  vertices: Vec3[];
  faces: MeshFace[];
  edges: Array<[number, number]>;
  radius: number;
}

const FACES_LABEL = (n: number): string => `${n} 面`;

/** Newell 法：对任意多边形顶点环求法线，比只取前三点更稳。 */
function faceNormal(vertices: readonly Vec3[], indices: readonly number[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < indices.length; i++) {
    const a = vertices[indices[i]!]!;
    const b = vertices[indices[(i + 1) % indices.length]!]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return normalize([nx, ny, nz]);
}

/**
 * 统一外法线朝向，并把每个面的索引改成满足右手定则的顺序。
 * 对每个面给一个参考点 ref：外法线应当指向「面中心背离 ref」的一侧。
 * 对包含原点的闭合体，ref 取各面所属盒体的中心即可（交叉双板分两块传）。
 */
function buildMesh(
  id: ShapeId,
  label: string,
  note: string,
  vertices: Vec3[],
  loops: number[][],
  refForFace: (loop: number[]) => Vec3,
  outwardDirForFace?: (loop: number[], n: Vec3) => Vec3,
  tintForFace?: (faceIndex: number) => number,
): Mesh {
  const faces: MeshFace[] = loops.map((loop, fi) => {
    const idx = loop.slice();
    const center: Vec3 = [0, 0, 0];
    for (const i of idx) {
      center[0] += vertices[i]![0] / idx.length;
      center[1] += vertices[i]![1] / idx.length;
      center[2] += vertices[i]![2] / idx.length;
    }
    let n = faceNormal(vertices, idx);
    const refDir = outwardDirForFace ? outwardDirForFace(loop, n) : sub(center, refForFace(idx));
    if (dot(n, refDir) < 0) {
      idx.reverse();
      n = faceNormal(vertices, idx);
    }
    return { indices: idx, normal: n, tint: tintForFace ? tintForFace(fi) : fi / Math.max(1, loops.length - 1) };
  });

  // 从面表提取无向边并去重：立方体自然得到 12 条边，不会出现对角线或重复边。
  const seen = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (const face of faces) {
    const loop = face.indices;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!;
      const b = loop[(i + 1) % loop.length]!;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = `${lo}:${hi}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push([lo, hi]);
      }
    }
  }

  let radius = 0;
  for (const v of vertices) radius = Math.max(radius, Math.hypot(v[0], v[1], v[2]));

  return { id, label, note, vertices, faces, edges, radius };
}

function buildCube(): Mesh {
  const v: Vec3[] = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ];
  const loops = [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
    [0, 1, 5, 4], // -Y
    [3, 7, 6, 2], // +Y
  ];
  return buildMesh(
    'cube',
    '立方体',
    '闭合凸体：8 个顶点、6 个四边形面、12 条边。凸体上「背面剔除」与「背面剔除 + 画家算法」结果一致。',
    v,
    loops,
    () => [0, 0, 0],
  );
}

function buildTetrahedron(): Mesh {
  const s = 1.08;
  const v: Vec3[] = [
    [s, s, s], [s, -s, -s], [-s, s, -s], [-s, -s, s],
  ];
  const loops = [
    [0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3],
  ];
  return buildMesh(
    'tetrahedron',
    '四面体',
    `正四面体：4 个顶点、${FACES_LABEL(4)}、6 条边。面少、夹角大，适合看清面法线与背面剔除的对应关系。`,
    v,
    loops,
    () => [0, 0, 0],
  );
}

function buildOctahedron(): Mesh {
  const s = 1.32;
  const v: Vec3[] = [
    [s, 0, 0], [-s, 0, 0], [0, s, 0], [0, -s, 0], [0, 0, s], [0, 0, -s],
  ];
  const loops = [
    [0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4],
    [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5],
  ];
  return buildMesh(
    'octahedron',
    '八面体',
    '正八面体：6 个顶点、8 个三角形面、12 条边，仍是闭合凸体，画家算法按中心排序对它始终正确。',
    v,
    loops,
    () => [0, 0, 0],
  );
}

function buildTorus(): Mesh {
  const major = 1.3;
  const minor = 0.52;
  const nu = 24;
  const nv = 12;
  const vertices: Vec3[] = [];
  const pointAt = (u: number, v: number): Vec3 => [
    (major + minor * Math.cos(v)) * Math.cos(u),
    minor * Math.sin(v),
    (major + minor * Math.cos(v)) * Math.sin(u),
  ];
  for (let i = 0; i < nu; i++) {
    const u = (i / nu) * Math.PI * 2;
    for (let j = 0; j < nv; j++) {
      const v = (j / nv) * Math.PI * 2;
      vertices.push(pointAt(u, v));
    }
  }
  const loops: number[][] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const i1 = (i + 1) % nu;
      const j1 = (j + 1) % nv;
      loops.push([i * nv + j, i1 * nv + j, i1 * nv + j1, i * nv + j1]);
    }
  }
  // 管面外法线（含内环朝孔心的一侧）沿径向公式给出，避免拿全局原点当参考点把内环法线判反。
  const tubeNormal = (loop: number[]): Vec3 => {
    const center: Vec3 = [0, 0, 0];
    for (const idx of loop) {
      center[0] += vertices[idx]![0] / loop.length;
      center[1] += vertices[idx]![1] / loop.length;
      center[2] += vertices[idx]![2] / loop.length;
    }
    const u = Math.atan2(center[2], center[0]);
    const ringDist = Math.hypot(center[0], center[2]) - major;
    return normalize([ringDist * Math.cos(u), center[1], ringDist * Math.sin(u)]);
  };
  return buildMesh(
    'torus',
    '环面',
    `环面是凹物体（${nu * nv} 个面）：不同部位的面在屏幕上重叠时平均深度不能代表先后，画家算法会出现局部穿插错误。`,
    vertices,
    loops,
    () => [0, 0, 0],
    (loop) => tubeNormal(loop),
    // 沿管截面平滑过渡的色带：一旦远处的面被错排盖到近处，色带会突然断开，肉眼极易察觉。
    (fi) => (fi % nv) / nv,
  );
}

function boxVertices(sx: number, sy: number, sz: number): Vec3[] {
  const x = sx / 2;
  const y = sy / 2;
  const z = sz / 2;
  return [
    [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
    [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],
  ];
}

const BOX_LOOPS = [
  [0, 3, 2, 1], [4, 5, 6, 7], [0, 4, 7, 3], [1, 2, 6, 5], [0, 1, 5, 4], [3, 7, 6, 2],
];

function transformAll(verts: readonly Vec3[], m: Mat4): Vec3[] {
  return verts.map((p) => {
    const [x, y, z, w] = transformPoint(m, p);
    return [x / w, y / w, z / w];
  });
}

function buildCross(): Mesh {
  const base = boxVertices(3.3, 0.26, 1.7);
  const tilt: Mat4 = mat4Multiply(mat4RotationZ(0.95), mat4RotationY(0.85));
  const a = transformAll(base, tilt);
  const b = base.slice();
  // 两块薄板的中心都在原点并互相斜插；外法线参考点取各自所属盒体的形心（均位于原点）。
  const centerOf = (verts: Vec3[]): Vec3 => {
    const c: Vec3 = [0, 0, 0];
    for (const p of verts) {
      c[0] += p[0] / verts.length;
      c[1] += p[1] / verts.length;
      c[2] += p[2] / verts.length;
    }
    return c;
  };
  const ca = centerOf(a);
  const cb = centerOf(b);
  const loopsA = BOX_LOOPS.map((l) => l.slice());
  const loopsB = BOX_LOOPS.map((l) => l.map((i) => i + a.length));
  return buildMesh(
    'cross',
    '交叉双板',
    '两块互相贯穿的薄长方体：相交多边形不存在全局正确的面排序，任何面级画家算法在交线附近都会错，只能交给逐像素 Z-buffer。',
    [...a, ...b],
    [...loopsA, ...loopsB],
    (loop) => (loop[0]! < a.length ? ca : cb),
    undefined,
    // 两块薄板各用一族颜色（偏 accent / 偏 coral），交叉处谁盖住谁一目了然。
    (fi) => (fi < 6 ? 0.04 + fi * 0.015 : 0.9 + (fi - 6) * 0.015),
  );
}

export const SHAPE_BUILDERS: ReadonlyArray<{ id: ShapeId; build: () => Mesh }> = [
  { id: 'cube', build: buildCube },
  { id: 'tetrahedron', build: buildTetrahedron },
  { id: 'octahedron', build: buildOctahedron },
  { id: 'torus', build: buildTorus },
  { id: 'cross', build: buildCross },
];

const cache = new Map<ShapeId, Mesh>();

export function getMesh(id: ShapeId): Mesh {
  let m = cache.get(id);
  if (!m) {
    const entry = SHAPE_BUILDERS.find((s) => s.id === id);
    if (!entry) throw new Error(`未知形状：${id}`);
    m = entry.build();
    cache.set(id, m);
  }
  return m;
}
