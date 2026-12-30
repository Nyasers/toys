// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * geometry.ts —— 球面的三种几何来源（纯计算，不接触 DOM）。
 *
 * 1. Bezier 球：6 片双三次（4×4 控制点）Bezier 曲面，用 de Casteljau 求值，
 *    相邻片共享边界上的 4 个控制点，保证位置连续（无裂缝）。
 * 2. UV 经纬球：经典 (θ, φ) 参数化采样成四边形再切三角形，极点处经线汇聚退化。
 * 3. 正二十面体细分球：20 个正三角形递归四分，每条新边的中点投影回单位球面。
 */

export type Vec3 = readonly [number, number, number];

export const vAdd = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vSub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vScale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const vDot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vCross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const vLen = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const vNorm = (a: Vec3): Vec3 => {
  const l = vLen(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/* ── Bezier 求值：Bernstein 与 de Casteljau ─────────────────── */

/** n 次 Bernstein 基函数 b_{i,n}(t) = C(n,i) t^i (1-t)^(n-i)。 */
export function bernstein(i: number, n: number, t: number): number {
  let comb = 1;
  for (let k = 0; k < i; k++) comb = (comb * (n - k)) / (k + 1);
  return comb * Math.pow(t, i) * Math.pow(1 - t, n - i);
}

/** Bernstein 基直接求值双 n 次曲面：S(u,v) = Σ_i Σ_j b_{i,n}(u) b_{j,n}(v) P_{ij}。 */
export function evalBernstein(net: readonly (readonly Vec3[])[], u: number, v: number): Vec3 {
  const m = net.length - 1;
  const n = net[0].length - 1;
  let out: Vec3 = [0, 0, 0];
  for (let i = 0; i <= m; i++) {
    const bu = bernstein(i, m, u);
    for (let j = 0; j <= n; j++) {
      out = vAdd(out, vScale(net[i][j], bu * bernstein(j, n, v)));
    }
  }
  return out;
}

/**
 * de Casteljau 递推（三角形法则）：
 * 每步只做线性插值 P_k^(r) = (1-t) P_k^(r-1) + t P_{k+1}^(r-1)，递归到只剩 1 个点。
 * 支持任意 rows × cols 控制网（求偏导数时网络会变成 3×4 / 4×3）。
 */
export function deCasteljau1D(pts: readonly Vec3[], t: number): Vec3 {
  let cur = pts.map((p) => p as Vec3);
  for (let r = cur.length - 1; r >= 1; r--) {
    const next: Vec3[] = [];
    for (let k = 0; k < r; k++) {
      next.push(vAdd(vScale(cur[k], 1 - t), vScale(cur[k + 1], t)));
    }
    cur = next;
  }
  return cur[0];
}

/**
 * 双参数 Bezier 曲面：net[i][j] 中 i 沿 u、j 沿 v。
 * 固定每个 j，取出沿 i 变化的一列做 u 方向 de Casteljau，得到只随 v 变化的一列点，
 * 再沿 j 对这些点做一次 v 方向 de Casteljau。
 */
export function evalDeCasteljau(
  net: readonly (readonly Vec3[])[],
  u: number,
  v: number,
): Vec3 {
  const cols = net[0].length;
  const alongU: Vec3[] = [];
  for (let j = 0; j < cols; j++) {
    alongU.push(deCasteljau1D(net.map((row) => row[j]), u));
  }
  return deCasteljau1D(alongU, v);
}

/* ── 6 片双三次 Bezier 球面片 ───────────────────────────────── */

export interface BezierPatch {
  /** 4×4 控制网，P[i][j] 中 i 沿局部 U、j 沿局部 V。 */
  readonly net: Vec3[][];
  /** 片名（+X / -X / ...），只用于调试与展示。 */
  readonly label: string;
  /** 跨边导数用的偏导控制网（3×4 与 4×3）。 */
  readonly duNet: Vec3[][];
  readonly dvNet: Vec3[][];
}

/**
 * 内部 4 个控制点的横向 / 纵向半宽与轴向高度。
 * 轴向 1.2133 大于球半径 1：控制多边形本来就在曲面外侧「提」着曲面走，
 * 内部点略向外提才能抵消边界内收带来的塌陷。这组值把整片曲面相对单位球的
 * 最大径向偏差压到了约 0.022%（见 radialApproxError）。
 */
const INNER_A = 0.3413;
const INNER_Z = 1.2133;

/** 在局部坐标系（法向 +Z）生成 4×4 控制网。 */
function buildLocalGrid(): Vec3[][] {
  const s = 1 / Math.sqrt(3); // 立方体角点 (±1,±1,±1) 投影到单位球后的坐标分量
  const A: Vec3 = [-s, -s, s];
  const B: Vec3 = [s, -s, s];
  const C: Vec3 = [s, s, s];
  const D: Vec3 = [-s, s, s];

  // 每条边界弧在球心处张角 Θ = arccos(1/3)（相邻立方体面夹角对应的球心角）。
  // 三次 Bezier 逼近圆弧的标准切线柄长：k = 4/3 · tan(Θ/4)。
  const theta = Math.acos(1 / 3);
  const k = (4 / 3) * Math.tan(theta / 4);

  // 两个角点之间沿大圆弧（过原点平面截单位球所得圆）的三次 Bezier 控制点。
  const edge = (p: Vec3, q: Vec3): Vec3[] => {
    const planeN = vNorm(vCross(p, q)); // 大圆所在平面的法向
    const dir = vSub(q, p);
    let tp = vCross(planeN, p);
    if (vDot(tp, dir) < 0) tp = vScale(tp, -1);
    let tq = vCross(planeN, q);
    if (vDot(tq, dir) < 0) tq = vScale(tq, -1);
    return [p, vAdd(p, vScale(tp, k)), vAdd(q, vScale(tq, -k)), q];
  };

  const bottom = edge(A, B);
  const top = edge(D, C);
  const left = edge(A, D);
  const right = edge(B, C);

  return [
    [bottom[0], left[1], left[2], top[0]],
    [bottom[1], [-INNER_A, -INNER_A, INNER_Z], [-INNER_A, INNER_A, INNER_Z], top[1]],
    [bottom[2], [INNER_A, -INNER_A, INNER_Z], [INNER_A, INNER_A, INNER_Z], top[2]],
    [bottom[3], right[1], right[2], top[3]],
  ];
}

/** 六个面的局部标架 (U, V, N)：均满足 U × V = N（朝外），保证片与片取向一致。 */
const FACE_FRAMES: ReadonlyArray<{ label: string; n: Vec3; u: Vec3; v: Vec3 }> = [
  { label: '+Z', n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { label: '+X', n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { label: '+Y', n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { label: '-Z', n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  { label: '-X', n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { label: '-Y', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
];

let cachedPatches: BezierPatch[] | null = null;

/** 6 片控制网只构造一次。 */
export function getPatches(): readonly BezierPatch[] {
  if (cachedPatches) return cachedPatches;
  const local = buildLocalGrid();
  cachedPatches = FACE_FRAMES.map(({ label, n, u, v }) => {
    const toWorld = (p: Vec3): Vec3 => vAdd(vAdd(vScale(u, p[0]), vScale(v, p[1])), vScale(n, p[2]));
    const net = local.map((row) => row.map(toWorld));
    const duNet: Vec3[][] = [];
    const dvNet: Vec3[][] = [];
    for (let i = 0; i < 3; i++) {
      duNet.push([]);
      for (let j = 0; j < 4; j++) duNet[i].push(vScale(vSub(net[i + 1][j], net[i][j]), 3));
    }
    for (let i = 0; i < 4; i++) {
      dvNet.push([]);
      for (let j = 0; j < 3; j++) dvNet[i].push(vScale(vSub(net[i][j + 1], net[i][j]), 3));
    }
    return { net, label, duNet, dvNet };
  });
  return cachedPatches;
}

/** 控制多边形连线（每片 24 段：横向 12 + 纵向 12）。 */
export function patchControlEdges(): Array<[number, number]> {
  // 返回的是 16 个点扁平数组的下标对（idx = i*4 + j）。
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      if (i < 3) edges.push([i * 4 + j, (i + 1) * 4 + j]);
      if (j < 3) edges.push([i * 4 + j, i * 4 + j + 1]);
    }
  }
  return edges;
}

/* ── 统一三角网格结构 ───────────────────────────────────────── */

export interface Mesh {
  readonly kind: 'bezier' | 'uv' | 'ico';
  /** 模型空间（单位球半径 1）顶点。 */
  readonly positions: Vec3[];
  /** 与 positions 对应的单位法向（朝外）。 */
  readonly normals: Vec3[];
  readonly triangles: Array<readonly [number, number, number]>;
  /** 每个三角形对应的配色分组（Bezier 为片号 0..5，其余为子块编号）。 */
  readonly groups: number[];
  /** 原始控制点/特征顶点（仅 Bezier 用于画控制网；每片 16 个共 96 个）。 */
  readonly controlPoints: Vec3[];
  readonly controlEdges: Array<[number, number]>;
  /** 曲面相对单位球的最大径向偏差（Bezier 为控制网本身的逼近误差，与细分无关）。 */
  readonly radialError: number;
}

/** 曲面片本身的径向逼近误差：固定采样 32×32 网格，不随显示细分滑块变化。 */
function measurePatchError(patches: readonly BezierPatch[]): number {
  let worst = 0;
  for (const patch of patches) {
    for (let i = 0; i <= 32; i++) {
      for (let j = 0; j <= 32; j++) {
        const p = evalDeCasteljau(patch.net, i / 32, j / 32);
        worst = Math.max(worst, Math.abs(vLen(p) - 1));
      }
    }
  }
  return worst;
}

/** 把 (u,v) 参数域的二维点阵切成三角形；奇偶交替翻转对角线，减少方向性偏置。 */
function gridTriangles(
  gridIdx: (i: number, j: number) => number,
  n: number,
  m: number,
  push: (tri: [number, number, number]) => void,
): void {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const a = gridIdx(i, j);
      const b = gridIdx(i + 1, j);
      const c = gridIdx(i + 1, j + 1);
      const d = gridIdx(i, j + 1);
      if ((i + j) % 2 === 0) {
        push([a, b, c]);
        push([a, c, d]);
      } else {
        push([a, b, d]);
        push([b, c, d]);
      }
    }
  }
}

export function buildBezierMesh(seg: number): Mesh {
  const n = Math.max(1, Math.round(seg));
  const patches = getPatches();
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const triangles: Array<readonly [number, number, number]> = [];
  const groups: number[] = [];
  const controlPoints: Vec3[] = [];
  const controlEdges: Array<[number, number]> = [];
  const localEdges = patchControlEdges();

  patches.forEach((patch, pi) => {
    const base = positions.length;
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n; j++) {
        const u = i / n;
        const v = j / n;
        const p = evalDeCasteljau(patch.net, u, v);
        let normal = vNorm(vCross(evalDeCasteljau(patch.duNet, u, v), evalDeCasteljau(patch.dvNet, u, v)));
        if (vDot(normal, p) < 0) normal = vScale(normal, -1);
        positions.push(p);
        normals.push(normal);
      }
    }
    gridTriangles(
      (i, j) => base + i * (n + 1) + j,
      n,
      n,
      (tri) => {
        // 局部 U×V=N 朝外，但 gridTriangles 按 i 先行、j 后列编号时 (a,b,c) 绕向需检查
        triangles.push(tri);
        groups.push(pi);
      },
    );

    const cBase = controlPoints.length;
    for (const row of patch.net) for (const p of row) controlPoints.push(p);
    for (const [a, b] of localEdges) controlEdges.push([cBase + a, cBase + b]);
  });

  return {
    kind: 'bezier',
    positions,
    normals,
    triangles,
    groups,
    controlPoints,
    controlEdges,
    radialError: measurePatchError(patches),
  };
}

/** 经纬 UV 球：n 条纬带 × 2n 条经带。极点处 2n 个经度顶点重合，形成退化顶点扇。 */
export function buildUvMesh(seg: number): Mesh {
  const lat = Math.max(2, Math.round(seg));
  const lon = lat * 2;
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const rawTris: Array<[number, number, number]> = [];

  // 标准经纬参数化：极点放在 ±Y，方便与常用纹理坐标对应。
  for (let i = 0; i <= lat; i++) {
    const theta = (Math.PI * i) / lat; // 0 在北极 (+Y)
    for (let j = 0; j <= lon; j++) {
      const phi = (2 * Math.PI * j) / lon;
      const p: Vec3 = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)];
      positions.push(p);
      normals.push(vNorm(p));
    }
  }

  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j;
      const b = (i + 1) * (lon + 1) + j;
      const c = (i + 1) * (lon + 1) + (j + 1);
      const d = i * (lon + 1) + (j + 1);
      // 极点行的四边形有一条边长度为 0，只取非退化的那一个三角形
      if (i !== 0) rawTris.push([a, b, c]);
      if (i !== lat - 1) rawTris.push([a, c, d]);
    }
  }

  // 保证所有面绕向朝外（法向与顶点方向同向），消除参数化手性带来的反法向。
  const triangles: Array<readonly [number, number, number]> = [];
  const groups: number[] = [];
  for (const [ia, ib, ic] of rawTris) {
    const pa = positions[ia];
    const pb = positions[ib];
    const pc = positions[ic];
    const fn = vCross(vSub(pb, pa), vSub(pc, pa));
    if (vLen(fn) < 1e-12) continue; // 重合极点产生的零面积面
    if (vDot(fn, pa) < 0) {
      triangles.push([ia, ic, ib]);
    } else {
      triangles.push([ia, ib, ic]);
    }
    // 按经度扇区给 6 组配色，方便看清经线向两极收拢
    const jMid = ((ia % (lon + 1)) + (ic % (lon + 1))) / 2;
    groups.push(Math.floor((jMid / lon) * 6) % 6);
  }

  return { kind: 'uv', positions, normals, triangles, groups, controlPoints: [], controlEdges: [], radialError: 0 };
}

/** 正二十面体及其逐次四分细分（level 次，三角形数 = 20 × 4^level）。 */
export function buildIcoMesh(level: number): Mesh {
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawVerts: Vec3[] = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  let verts: Vec3[] = rawVerts.map(vNorm);
  const baseFaces: Array<[number, number, number]> = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const orient = (a: number, b: number, c: number): [number, number, number] =>
    vDot(vCross(vSub(verts[b], verts[a]), vSub(verts[c], verts[a])), verts[a]) >= 0
      ? [a, b, c]
      : [a, c, b];
  let faces = baseFaces.map(([a, b, c]) => orient(a, b, c));

  const lv = Math.max(0, Math.min(4, Math.round(level)));
  for (let s = 0; s < lv; s++) {
    const midCache = new Map<string, number>();
    const midpoint = (a: number, b: number): number => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const hit = midCache.get(key);
      if (hit !== undefined) return hit;
      const idx = verts.length;
      verts.push(vNorm(vAdd(verts[a], verts[b])));
      midCache.set(key, idx);
      return idx;
    };
    const next: Array<[number, number, number]> = [];
    for (const [a, b, c] of faces) {
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next.map(([a, b, c]) => orient(a, b, c));
  }

  const triangles = faces.map((f) => f as readonly [number, number, number]);
  const groups = triangles.map(([ia, ib, ic]) => {
    // 用面心方向给一个稳定的分组色相（对 6 组取模），让细分后仍能看出分块
    const cx = verts[ia][0] + verts[ib][0] + verts[ic][0];
    const cy = verts[ia][1] + verts[ib][1] + verts[ic][1];
    const sector = Math.floor(((Math.atan2(cy, cx) + Math.PI) / (2 * Math.PI)) * 6);
    return Math.min(5, Math.max(0, sector));
  });

  return {
    kind: 'ico',
    positions: verts,
    normals: verts.map(vNorm),
    triangles,
    groups,
    controlPoints: [],
    controlEdges: [],
    radialError: 0,
  };
}

/** 对照球细分滑块值映射到二十面体细分层数（0..4）。 */
export function icoLevelForSeg(seg: number): number {
  if (seg <= 2) return 0;
  if (seg <= 4) return 1;
  if (seg <= 9) return 2;
  if (seg <= 16) return 3;
  return 4;
}

/** 自检：同一组控制网上 de Casteljau 与 Bernstein 基展开应当数值等价。 */
export function checkEquivalence(): number {
  let maxDiff = 0;
  for (const patch of getPatches()) {
    for (const [u, v] of [[0, 0], [0.13, 0.87], [0.37, 0.42], [0.5, 0.5], [1, 1]]) {
      const a = evalDeCasteljau(patch.net, u, v);
      const b = evalBernstein(patch.net, u, v);
      maxDiff = Math.max(maxDiff, vLen(vSub(a, b)));
    }
  }
  return maxDiff;
}
