// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * math.ts —— 三维管线用到的向量与 4×4 矩阵运算。
 *
 * 约定（务必全包统一）：
 *   · 列向量：点写作 (x, y, z, 1)ᵀ，矩阵在左、点在右：p' = M · p。
 *   · 矩阵乘法 A · B 表示「先做 B 再做 A」，不能交换顺序。
 *   · 存储用列主序长度 16 的数组：m[col * 4 + row]，与 OpenGL / WebGL 一致，
 *     所以平移分量落在 m[12]、m[13]、m[14]。
 *   · 视图空间相机在原点、朝 -Z 方向看，右手坐标系：x 向右、y 向上、z 指向观众。
 */

export type Vec3 = [number, number, number];

/** 列主序 4×4 矩阵。 */
export type Mat4 = Float64Array;

export type Vec4 = [number, number, number, number];

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const scaleVec = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

export function normalize(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]);
  return len > 1e-12 ? [a[0] / len, a[1] / len, a[2] / len] : [0, 0, 1];
}

export function mat4Identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** C = A · B：对点右乘时，B 先作用。 */
export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row]! * b[col * 4 + 0]! +
        a[1 * 4 + row]! * b[col * 4 + 1]! +
        a[2 * 4 + row]! * b[col * 4 + 2]! +
        a[3 * 4 + row]! * b[col * 4 + 3]!;
    }
  }
  return out;
}

export function mat4RotationX(rad: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

export function mat4RotationY(rad: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

export function mat4RotationZ(rad: number): Mat4 {
  const m = mat4Identity();
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

export function mat4Scale(s: number): Mat4 {
  const m = mat4Identity();
  m[0] = m[5] = m[10] = s;
  return m;
}

/** 刚体视图矩阵：把世界点变换到「相机位于 eye、看向 target」的视图坐标系。 */
export function mat4LookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const f = normalize(sub(target, eye));
  const s = normalize(cross(f, up));
  const u = cross(s, f);
  const m = mat4Identity();
  // 三个基向量在矩阵里按行出现（存成列主序的 m[row + col*4]）：
  m[0] = s[0];
  m[4] = s[1];
  m[8] = s[2];
  m[1] = u[0];
  m[5] = u[1];
  m[9] = u[2];
  m[2] = -f[0];
  m[6] = -f[1];
  m[10] = -f[2];
  m[12] = -dot(s, eye);
  m[13] = -dot(u, eye);
  m[14] = dot(f, eye);
  return m;
}

/** 透视投影：把视空间 [-near, -far] 的深度映射进裁剪空间，w_clip = -z_view。 */
export function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  const m = new Float64Array(16);
  const f = 1 / Math.tan(fovYRad / 2);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

/** 正交投影：halfHeight 为取景框半高，结果 w_clip 恒为 1。 */
export function mat4Ortho(halfHeight: number, aspect: number, near: number, far: number): Mat4 {
  const m = mat4Identity();
  const hw = halfHeight * aspect;
  m[0] = 1 / hw;
  m[5] = 1 / halfHeight;
  m[10] = -2 / (far - near);
  m[12] = 0;
  m[13] = 0;
  m[14] = -(far + near) / (far - near);
  return m;
}

/** 齐次点变换：返回 [x, y, z, w]，不做除法（投影除法由调用方显式完成）。 */
export function transformPoint(m: Mat4, p: Vec3): Vec4 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15],
  ];
}

/** 方向向量变换：w=0，忽略平移。仅用于纯旋转（含均匀缩放）下的法线，非均匀缩放需用逆置矩阵。 */
export function transformDir(m: Mat4, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
  ];
}
