// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * raster.ts —— 纯 CPU 软件光栅器。
 *
 * 不依赖 Canvas 渐变或 WebGL：每个三角形自己算包围盒、重心坐标与深度，
 * Flat / Gouraud / Phong 的差别全部发生在像素写入前的光照与插值步骤里。
 * 采用正交投影：深度就是视图空间 z，且视线方向 V=(0,0,1) 恒定。
 */

import type { PinwheelMesh } from './geometry';

export type ShadingModel = 'flat' | 'gouraud' | 'phong';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface RenderFrameOptions {
  model: ShadingModel;
  /** 3×3 行主序旋转矩阵：局部坐标 → 视图坐标。 */
  matrix: readonly number[];
  ambient: number;
  diffuse: number;
  specular: number;
  shininess: number;
  /** 指向光源的单位向量（视图空间）。 */
  lightX: number;
  lightY: number;
  lightZ: number;
  materials: readonly RgbColor[];
  wireframe: boolean;
  wireColor: string;
  accentColor: string;
  inkColor: string;
  panelColor: string;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 小端像素格式 ABGR（内存字节依次是 R、G、B、A）。 */
const packPixel = (r: number, g: number, b: number): number =>
  (0xff000000 |
    (Math.round(clamp01(b) * 255) << 16) |
    (Math.round(clamp01(g) * 255) << 8) |
    Math.round(clamp01(r) * 255)) >>>
  0;

const byteAt = (value: number, shift: number): number => (value >>> shift) & 255;

export class SoftwareRasterizer {
  readonly width: number;
  readonly height: number;

  private readonly pixels: Uint32Array;
  private readonly background: Uint32Array;
  private readonly zbuffer: Float32Array;

  private vx = new Float32Array(0);
  private vy = new Float32Array(0);
  private vz = new Float32Array(0);
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private nx = new Float32Array(0);
  private ny = new Float32Array(0);
  private nz = new Float32Array(0);

  private context: CanvasRenderingContext2D | null = null;
  private imageData: ImageData | null = null;
  private imageWords: Uint32Array | null = null;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint32Array(width * height);
    this.background = new Uint32Array(width * height);
    this.zbuffer = new Float32Array(width * height);
    this.setBackground({ r: 0.1, g: 0.1, b: 0.12 }, { r: 0.06, g: 0.06, b: 0.08 });
  }

  bind(canvas: HTMLCanvasElement): void {
    canvas.width = this.width;
    canvas.height = this.height;
    this.context = canvas.getContext('2d');
    this.imageData = this.context ? this.context.createImageData(this.width, this.height) : null;
    // ImageData 的字节序在主流桌面/移动平台都是小端，可直接按 32 位整块拷贝。
    this.imageWords =
      this.imageData && byteAt(0x01020304, 0) === 4
        ? new Uint32Array(this.imageData.data.buffer)
        : null;
  }

  /** 主题变化时预生成整幅底色，之后每帧直接整块拷贝。 */
  setBackground(top: RgbColor, bottom: RgbColor): void {
    for (let y = 0; y < this.height; y++) {
      const t = y / Math.max(1, this.height - 1);
      const packed = packPixel(
        top.r + (bottom.r - top.r) * t,
        top.g + (bottom.g - top.g) * t,
        top.b + (bottom.b - top.b) * t,
      );
      const start = y * this.width;
      this.background.fill(packed, start, start + this.width);
    }
  }

  private ensureCapacity(vertexCount: number): void {
    if (this.sx.length >= vertexCount) return;
    this.vx = new Float32Array(vertexCount);
    this.vy = new Float32Array(vertexCount);
    this.vz = new Float32Array(vertexCount);
    this.sx = new Float32Array(vertexCount);
    this.sy = new Float32Array(vertexCount);
    this.nx = new Float32Array(vertexCount);
    this.ny = new Float32Array(vertexCount);
    this.nz = new Float32Array(vertexCount);
  }

  /** 计算单个点的 Phong 光照（含镜面高光），供 Gouraud 顶点阶段复用。 */
  private shadeToRgb(
    nx: number,
    ny: number,
    nz: number,
    base: RgbColor,
    opts: RenderFrameOptions,
    out: Float32Array,
    offset: number,
  ): void {
    const ndotl = nx * opts.lightX + ny * opts.lightY + nz * opts.lightZ;
    const diffuse = ndotl > 0 ? ndotl : 0;
    const level = opts.ambient + opts.diffuse * diffuse;
    // 经典 Phong 高光：R = 2(N·L)N - L，视线 V = (0,0,1)，所以 R·V = 2(N·L)Nz - Lz。
    const rv = 2 * ndotl * nz - opts.lightZ;
    const specular =
      ndotl > 0 && rv > 0 ? opts.specular * Math.pow(rv, opts.shininess) : 0;
    out[offset] = base.r * level + specular;
    out[offset + 1] = base.g * level + specular;
    out[offset + 2] = base.b * level + specular;
  }

  render(mesh: PinwheelMesh, opts: RenderFrameOptions): void {
    this.ensureCapacity(mesh.vertexCount);
    this.pixels.set(this.background);
    this.zbuffer.fill(-1e9);

    const m = opts.matrix;
    const m0 = m[0] ?? 1;
    const m1 = m[1] ?? 0;
    const m2 = m[2] ?? 0;
    const m3 = m[3] ?? 0;
    const m4 = m[4] ?? 1;
    const m5 = m[5] ?? 0;
    const m6 = m[6] ?? 0;
    const m7 = m[7] ?? 0;
    const m8 = m[8] ?? 1;
    const scale = this.width * 0.255;
    const cx = this.width * 0.5;
    const cy = this.height * 0.51;

    const pos = mesh.positions;
    const nrm = mesh.normals;
    const vxArr = this.vx;
    const vyArr = this.vy;
    const vzArr = this.vz;
    const sxArr = this.sx;
    const syArr = this.sy;
    const nxArr = this.nx;
    const nyArr = this.ny;
    const nzArr = this.nz;

    for (let i = 0, p = 0; i < mesh.vertexCount; i++, p += 3) {
      const x = pos[p] ?? 0;
      const y = pos[p + 1] ?? 0;
      const z = pos[p + 2] ?? 0;
      const vx = m0 * x + m1 * y + m2 * z;
      const vy = m3 * x + m4 * y + m5 * z;
      const vz = m6 * x + m7 * y + m8 * z;
      vxArr[i] = vx;
      vyArr[i] = vy;
      vzArr[i] = vz;
      sxArr[i] = cx + vx * scale;
      syArr[i] = cy - vy * scale;

      const xn = nrm[p] ?? 0;
      const yn = nrm[p + 1] ?? 0;
      const zn = nrm[p + 2] ?? 1;
      nxArr[i] = m0 * xn + m1 * yn + m2 * zn;
      nyArr[i] = m3 * xn + m4 * yn + m5 * zn;
      nzArr[i] = m6 * xn + m7 * yn + m8 * zn;
    }

    const mode = opts.model === 'flat' ? 0 : opts.model === 'gouraud' ? 1 : 2;
    const indices = mesh.indices;
    const zbuf = this.zbuffer;
    const pixels = this.pixels;
    const width = this.width;
    const height = this.height;
    const vertexRgb = new Float32Array(9);
    const materials = opts.materials;

    for (let t = 0; t < indices.length; t += 3) {
      const i0 = indices[t] ?? 0;
      const i1 = indices[t + 1] ?? 0;
      const i2 = indices[t + 2] ?? 0;
      const x0 = sxArr[i0] ?? 0;
      const y0 = syArr[i0] ?? 0;
      const x1 = sxArr[i1] ?? 0;
      const y1 = syArr[i1] ?? 0;
      const x2 = sxArr[i2] ?? 0;
      const y2 = syArr[i2] ?? 0;

      const dx10 = x1 - x0;
      const dy10 = y1 - y0;
      const dx20 = x2 - x0;
      const dy20 = y2 - y0;
      const area = dx10 * dy20 - dy10 * dx20;
      if (Math.abs(area) < 1e-5) continue;

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
      if (minX > maxX || minY > maxY) continue;

      // 面法线：直接由当前三角形三条边叉乘得到，不是顶点法线的平均。
      const ax = (vxArr[i0] ?? 0);
      const ay = (vyArr[i0] ?? 0);
      const az = (vzArr[i0] ?? 0);
      const e1x = (vxArr[i1] ?? 0) - ax;
      const e1y = (vyArr[i1] ?? 0) - ay;
      const e1z = (vzArr[i1] ?? 0) - az;
      const e2x = (vxArr[i2] ?? 0) - ax;
      const e2y = (vyArr[i2] ?? 0) - ay;
      const e2z = (vzArr[i2] ?? 0) - az;
      let fnx = e1y * e2z - e1z * e2y;
      let fny = e1z * e2x - e1x * e2z;
      let fnz = e1x * e2y - e1y * e2x;
      const faceLen = Math.hypot(fnx, fny, fnz);
      if (faceLen < 1e-8) continue;
      fnx /= faceLen;
      fny /= faceLen;
      fnz /= faceLen;

      // 叶片是薄曲面、双面可见：背面朝向镜头时把光照法线翻到朝向镜头的一侧。
      const facing = fnz >= 0 ? 1 : -1;
      const base = materials[mesh.vertexMaterial[i0] ?? 0] ?? { r: 1, g: 1, b: 1 };

      let flatPacked = 0;
      let r0 = 0;
      let g0 = 0;
      let b0 = 0;
      let dr1 = 0;
      let dg1 = 0;
      let db1 = 0;
      let dr2 = 0;
      let dg2 = 0;
      let db2 = 0;

      if (mode === 0) {
        const ndotl = fnx * facing * opts.lightX + fny * facing * opts.lightY + fnz * facing * opts.lightZ;
        const diff = ndotl > 0 ? ndotl : 0;
        const level = opts.ambient + opts.diffuse * diff;
        const rv = 2 * ndotl * fnz * facing - opts.lightZ;
        const spec = ndotl > 0 && rv > 0 ? opts.specular * Math.pow(rv, opts.shininess) : 0;
        flatPacked = packPixel(base.r * level + spec, base.g * level + spec, base.b * level + spec);
      } else if (mode === 1) {
        this.shadeToRgb(
          nxArr[i0]! * facing,
          nyArr[i0]! * facing,
          nzArr[i0]! * facing,
          base,
          opts,
          vertexRgb,
          0,
        );
        this.shadeToRgb(
          nxArr[i1]! * facing,
          nyArr[i1]! * facing,
          nzArr[i1]! * facing,
          base,
          opts,
          vertexRgb,
          3,
        );
        this.shadeToRgb(
          nxArr[i2]! * facing,
          nyArr[i2]! * facing,
          nzArr[i2]! * facing,
          base,
          opts,
          vertexRgb,
          6,
        );
        r0 = vertexRgb[0]!;
        g0 = vertexRgb[1]!;
        b0 = vertexRgb[2]!;
        dr1 = vertexRgb[3]! - r0;
        dg1 = vertexRgb[4]! - g0;
        db1 = vertexRgb[5]! - b0;
        dr2 = vertexRgb[6]! - r0;
        dg2 = vertexRgb[7]! - g0;
        db2 = vertexRgb[8]! - b0;
      }

      const n0x = nxArr[i0]! * facing;
      const n0y = nyArr[i0]! * facing;
      const n0z = nzArr[i0]! * facing;
      const dn1x = nxArr[i1]! * facing - n0x;
      const dn1y = nyArr[i1]! * facing - n0y;
      const dn1z = nzArr[i1]! * facing - n0z;
      const dn2x = nxArr[i2]! * facing - n0x;
      const dn2y = nyArr[i2]! * facing - n0y;
      const dn2z = nzArr[i2]! * facing - n0z;

      const z0 = vzArr[i0] ?? 0;
      const dz1 = (vzArr[i1] ?? 0) - z0;
      const dz2 = (vzArr[i2] ?? 0) - z0;
      const invArea = 1 / area;
      const duDx = dy20 * invArea;
      const duDy = -dx20 * invArea;
      const dvDx = -dy10 * invArea;
      const dvDy = dx10 * invArea;

      const pxStart = minX + 0.5 - x0;
      const pyStart = minY + 0.5 - y0;
      let uRow = (pxStart * dy20 - pyStart * dx20) * invArea;
      let vRow = (dx10 * pyStart - dy10 * pxStart) * invArea;
      const lx = opts.lightX;
      const ly = opts.lightY;
      const lz = opts.lightZ;
      const ambient = opts.ambient;
      const kd = opts.diffuse;
      const ks = opts.specular;
      const shininess = opts.shininess;

      for (let y = minY; y <= maxY; y++) {
        let u = uRow;
        let v = vRow;
        uRow += duDy;
        vRow += dvDy;
        let index = y * width + minX;

        for (let x = minX; x <= maxX; x++, index++, u += duDx, v += dvDx) {
          if (u < -1e-5 || v < -1e-5 || u + v > 1.00001) continue;
          const depth = z0 + u * dz1 + v * dz2;
          if (depth <= zbuf[index]!) continue;
          zbuf[index] = depth;

          if (mode === 0) {
            pixels[index] = flatPacked;
          } else if (mode === 1) {
            pixels[index] = packPixel(
              r0 + u * dr1 + v * dr2,
              g0 + u * dg1 + v * dg2,
              b0 + u * db1 + v * db2,
            );
          } else {
            let pnx = n0x + u * dn1x + v * dn2x;
            let pny = n0y + u * dn1y + v * dn2y;
            let pnz = n0z + u * dn1z + v * dn2z;
            const invLen = 1 / (Math.hypot(pnx, pny, pnz) || 1);
            pnx *= invLen;
            pny *= invLen;
            pnz *= invLen;
            const ndotl = pnx * lx + pny * ly + pnz * lz;
            const diff = ndotl > 0 ? ndotl : 0;
            const level = ambient + kd * diff;
            const rv = 2 * ndotl * pnz - lz;
            const spec = ndotl > 0 && rv > 0 ? ks * Math.pow(rv, shininess) : 0;
            pixels[index] = packPixel(base.r * level + spec, base.g * level + spec, base.b * level + spec);
          }
        }
      }
    }
  }

  /** 把软件帧缓冲贴到页面 Canvas，再用 Canvas 2D 画辅助线框和光向罗盘。 */
  present(opts: RenderFrameOptions, mesh: PinwheelMesh): void {
    const ctx = this.context;
    const imageData = this.imageData;
    if (!ctx || !imageData) return;

    if (this.imageWords) {
      this.imageWords.set(this.pixels);
    } else {
      const bytes = imageData.data;
      for (let i = 0, b = 0; i < this.pixels.length; i++, b += 4) {
        const packed = this.pixels[i] ?? 0xff000000;
        bytes[b] = byteAt(packed, 0);
        bytes[b + 1] = byteAt(packed, 8);
        bytes[b + 2] = byteAt(packed, 16);
        bytes[b + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    if (opts.wireframe) {
      ctx.save();
      ctx.strokeStyle = opts.wireColor;
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      for (let t = 0; t < mesh.indices.length; t += 3) {
        const i0 = mesh.indices[t] ?? 0;
        const i1 = mesh.indices[t + 1] ?? 0;
        const i2 = mesh.indices[t + 2] ?? 0;
        const x0 = this.sx[i0] ?? 0;
        const y0 = this.sy[i0] ?? 0;
        ctx.moveTo(x0, y0);
        ctx.lineTo(this.sx[i1] ?? 0, this.sy[i1] ?? 0);
        ctx.lineTo(this.sx[i2] ?? 0, this.sy[i2] ?? 0);
        ctx.closePath();
      }
      ctx.stroke();
      ctx.restore();
    }

    // 右上角的光向罗盘：圆心是模型，箭头投影指向光源。
    const compassX = this.width - 27;
    const compassY = 27;
    ctx.save();
    ctx.fillStyle = opts.panelColor;
    ctx.strokeStyle = opts.wireColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(compassX, compassY, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const px = opts.lightX * 14;
    const py = -opts.lightY * 14;
    ctx.strokeStyle = opts.accentColor;
    ctx.fillStyle = opts.accentColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(compassX, compassY);
    ctx.lineTo(compassX + px, compassY + py);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(compassX + px, compassY + py, 2.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = opts.inkColor;
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('L', compassX, compassY - 23);
    ctx.restore();
  }
}
