// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * geometry.ts —— 可弯曲的四叶风车网格。
 *
 * 叶片不是平面多边形，而是参数曲面 (u, v) ∈ [0,1] × [-1,1]：
 * 沿半径伸出、沿角向甩出、沿 Z 拱起并扭转。顶点法线直接取参数偏导
 * ∂P/∂u × ∂P/∂v，避免三角形对角线方向影响平滑法线。
 */

export interface PinwheelMesh {
  /** 局部坐标 xyz 连续排列。 */
  positions: Float32Array;
  /** 单位顶点法线 xyz 连续排列。 */
  normals: Float32Array;
  indices: Uint32Array;
  /** 每个顶点对应的材质编号（0..3 为四片叶子，4 为轮毂）。 */
  vertexMaterial: Uint8Array;
  vertexCount: number;
  triangleCount: number;
}

type Vec3 = [number, number, number];

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const normalize = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
};

/** 第 bladeIndex 片叶子的局部参数曲面（还未绕 Z 复制旋转）。 */
function bladePoint(u: number, v: number, cup: number, bend: number): Vec3 {
  // 外缘随 v² 内收，让叶尖呈圆弧而不是矩形；根部略窄。
  const rInner = 0.27 + 0.04 * v * v;
  const rOuter = 1.62 - 0.2 * v * v;
  const r = rInner + (rOuter - rInner) * u;

  // 角向半宽（弧度）沿叶片先宽后窄，端点保留小宽度以避免整排退化三角形。
  const widthEnvelope = Math.pow(Math.sin(Math.PI * (0.1 + 0.8 * u)), 0.7);
  const halfAngle = 0.3 * widthEnvelope * (0.8 + 0.25 * u);
  const angle = bend * u + halfAngle * v;

  // 截面既拱起（1-v²）又扭转（v 随 u 放大），法线因此连续变化。
  const z =
    cup *
    (0.56 * v + 0.44 * (1 - v * v)) *
    Math.sin(Math.PI * (0.08 + 0.88 * u));

  return [r * Math.cos(angle), r * Math.sin(angle), z];
}

/** 参数曲面的平滑法线：中心差分求两个切向量再叉乘。 */
function bladeNormal(u: number, v: number, cup: number, bend: number): Vec3 {
  const eps = 1e-4;
  const u0 = Math.max(0, u - eps);
  const u1 = Math.min(1, u + eps);
  const v0 = Math.max(-1, v - eps);
  const v1 = Math.min(1, v + eps);
  // 边界处 u0/u1 或 v0/v1 退化为单侧差分，差分方向不变。
  const a = bladePoint(u1, v, cup, bend);
  const b = bladePoint(u0, v, cup, bend);
  const c = bladePoint(u, v1, cup, bend);
  const d = bladePoint(u, v0, cup, bend);
  const tangentU: Vec3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const tangentV: Vec3 = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
  const n = normalize(cross(tangentU, tangentV));
  return n[2] < 0 ? [-n[0], -n[1], -n[2]] : n;
}

/**
 * 生成四叶风车。subdivision 是每片叶子沿 u、v 两个方向的网格段数。
 * bend 固定为 28°，让四片叶子有纸风车的旋扭感；cup 由「叶面弯曲」滑块控制。
 */
export function buildPinwheelMesh(subdivision: number, cup: number): PinwheelMesh {
  const n = Math.max(2, Math.min(24, Math.round(subdivision)));
  const bend = (28 * Math.PI) / 180;

  const positions: number[] = [];
  const normals: number[] = [];
  const materials: number[] = [];
  const indices: number[] = [];

  const pushVertex = (p: Vec3, normal: Vec3, material: number): number => {
    const index = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    normals.push(normal[0], normal[1], normal[2]);
    materials.push(material);
    return index;
  };

  for (let blade = 0; blade < 4; blade++) {
    const rot = (blade * Math.PI) / 2;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const base = positions.length / 3;

    for (let i = 0; i <= n; i++) {
      const u = i / n;
      for (let j = 0; j <= n; j++) {
        const v = -1 + (2 * j) / n;
        const p = bladePoint(u, v, cup, bend);
        const normal = bladeNormal(u, v, cup, bend);
        pushVertex(
          [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]],
          [normal[0] * c - normal[1] * s, normal[0] * s + normal[1] * c, normal[2]],
          blade,
        );
      }
    }

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = base + i * (n + 1) + j;
        const b = a + 1;
        const d = a + (n + 1);
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
  }

  // 中心轴承毂：解析球面法线，让高光在球面上也能观察。
  const hubRadius = 0.25;
  const hubCenterZ = 0.03;
  const latitudes = 12;
  const longitudes = 20;
  const hubBase = positions.length / 3;
  for (let i = 0; i <= latitudes; i++) {
    const phi = (Math.PI * i) / latitudes;
    for (let j = 0; j <= longitudes; j++) {
      const theta = (2 * Math.PI * j) / longitudes;
      const normal: Vec3 = [
        Math.sin(phi) * Math.cos(theta),
        Math.sin(phi) * Math.sin(theta),
        Math.cos(phi),
      ];
      pushVertex(
        [
          hubRadius * normal[0],
          hubRadius * normal[1],
          hubCenterZ + hubRadius * normal[2],
        ],
        normal,
        4,
      );
    }
  }
  for (let i = 0; i < latitudes; i++) {
    for (let j = 0; j < longitudes; j++) {
      const a = hubBase + i * (longitudes + 1) + j;
      const b = a + 1;
      const d = a + longitudes + 1;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }

  const vertexCount = positions.length / 3;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    vertexMaterial: new Uint8Array(materials),
    vertexCount,
    triangleCount: indices.length / 3,
  };
}
