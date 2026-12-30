// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/* 像素画工坊 · app.js
 * 纯浏览器端：加载图片 → 下采样 → 调色板量化 → 抖动 → 导出 PNG
 * 不依赖任何库；所有计算在本地完成。
 */
export function mountPixelate() {
  "use strict";

  const SAMPLING_HINT = {
    box: "面积平均：每个目标像素取其覆盖区域的平均色。先滤波再采样，细纹理不会变成摩尔纹。",
    nearest: "最近邻：只取源图对应位置的一个点，不做预滤波。速度快，但细纹理会混叠成摩尔纹。",
  };

  const DITHER_HINT = {
    none: "无抖动：每个像素直接取最近的调色板色，色阶交界处会有色带。",
    fs: "Floyd–Steinberg：把量化误差按 7/16、3/16、5/16、1/16 扩散给右边的像素，用点的疏密模拟中间色。",
    bayer: "Bayer 4×4：固定阈值矩阵做有序抖动，图案规则、可复现，适合做旧风格。",
  };

  // 4×4 Bayer 阈值矩阵（0..15）
  const BAYER4 = [
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
  ];

  const MAX_SOURCE = 1600; // 源图限宽，避免大图在纯 JS 里卡住

  const state = {
    src: null, // { width, height, data } 源图像素
    width: 64,
    sampling: "box",
    palette: 16,
    dither: "none",
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    srcCanvas: $("srcCanvas"),
    outCanvas: $("outCanvas"),
    stage: $("stage"),
    empty: $("empty"),
    outInfo: $("outInfo"),
    note: $("note"),
    fileInput: $("fileInput"),
    widthRange: $("widthRange"),
    widthOut: $("widthOut"),
    samplingSeg: $("samplingSeg"),
    samplingHint: $("samplingHint"),
    paletteRange: $("paletteRange"),
    paletteOut: $("paletteOut"),
    paletteOff: $("paletteOff"),
    swatches: $("swatches"),
    ditherSeg: $("ditherSeg"),
    ditherHint: $("ditherHint"),
    exportBtn: $("exportBtn"),
    exportScale: $("exportScale"),
  };

  // ---------------------------------------------------------------- 采样

  /** 最近邻下采样：目标像素取源图对应位置的一个点 */
  function nearestDownsample(src, dw, dh) {
    const { width: sw, height: sh, data } = src;
    const out = new ImageData(dw, dh);
    const sx = sw / dw;
    const sy = sh / dh;
    for (let y = 0; y < dh; y++) {
      const iy = Math.min(sh - 1, Math.floor((y + 0.5) * sy));
      for (let x = 0; x < dw; x++) {
        const ix = Math.min(sw - 1, Math.floor((x + 0.5) * sx));
        const i = (iy * sw + ix) * 4;
        const o = (y * dw + x) * 4;
        out.data[o] = data[i];
        out.data[o + 1] = data[i + 1];
        out.data[o + 2] = data[i + 2];
        out.data[o + 3] = 255;
      }
    }
    return out;
  }

  /** 面积平均（盒式滤波）下采样：按覆盖面积加权平均，边界按浮点重叠面积计算 */
  function boxDownsample(src, dw, dh) {
    const { width: sw, height: sh, data } = src;
    const out = new ImageData(dw, dh);
    const sx = sw / dw;
    const sy = sh / dh;

    for (let y = 0; y < dh; y++) {
      const y0 = y * sy;
      const y1 = (y + 1) * sy;
      const iy0 = Math.floor(y0);
      const iy1 = Math.min(sh, Math.ceil(y1));
      for (let x = 0; x < dw; x++) {
        const x0 = x * sx;
        const x1 = (x + 1) * sx;
        const ix0 = Math.floor(x0);
        const ix1 = Math.min(sw, Math.ceil(x1));

        let r = 0;
        let g = 0;
        let b = 0;
        let wsum = 0;
        for (let yy = iy0; yy < iy1; yy++) {
          const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
          if (wy <= 0) continue;
          const row = yy * sw;
          for (let xx = ix0; xx < ix1; xx++) {
            const wx = Math.min(x1, xx + 1) - Math.max(x0, xx);
            if (wx <= 0) continue;
            const w = wx * wy;
            const i = (row + xx) * 4;
            r += data[i] * w;
            g += data[i + 1] * w;
            b += data[i + 2] * w;
            wsum += w;
          }
        }
        const o = (y * dw + x) * 4;
        out.data[o] = Math.round(r / wsum);
        out.data[o + 1] = Math.round(g / wsum);
        out.data[o + 2] = Math.round(b / wsum);
        out.data[o + 3] = 255;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- 调色板：中位切分

  function makeBox(colors) {
    const min = [255, 255, 255];
    const max = [0, 0, 0];
    for (const c of colors) {
      for (let k = 0; k < 3; k++) {
        if (c[k] < min[k]) min[k] = c[k];
        if (c[k] > max[k]) max[k] = c[k];
      }
    }
    let channel = 0;
    let range = -1;
    for (let k = 0; k < 3; k++) {
      const d = max[k] - min[k];
      if (d > range) {
        range = d;
        channel = k;
      }
    }
    let r = 0;
    let g = 0;
    let b = 0;
    for (const c of colors) {
      r += c[0];
      g += c[1];
      b += c[2];
    }
    const n = colors.length;
    return { colors, channel, range, avg: [Math.round(r / n), Math.round(g / n), Math.round(b / n)] };
  }

  /** 中位切分：每次挑最长颜色轴的盒子，按中位数一分为二，直到 n 个盒子 */
  function medianCut(img, n) {
    const { width: w, height: h, data } = img;
    const colors = new Array(w * h);
    for (let i = 0, j = 0; j < colors.length; j++, i += 4) {
      colors[j] = [data[i], data[i + 1], data[i + 2]];
    }
    let boxes = [makeBox(colors)];
    while (boxes.length < n) {
      let bi = -1;
      let bestScore = -1;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.colors.length < 2) continue;
        // 范围 × 像素数：既看颜色跨度，也看影响面积
        const score = b.range * b.colors.length;
        if (score > bestScore) {
          bestScore = score;
          bi = i;
        }
      }
      if (bi < 0) break;
      const box = boxes[bi];
      const ch = box.channel;
      box.colors.sort((p, q) => p[ch] - q[ch]);
      const mid = box.colors.length >> 1;
      const left = box.colors.slice(0, mid);
      const right = box.colors.slice(mid);
      boxes.splice(bi, 1, makeBox(left), makeBox(right));
    }
    return boxes.map((b) => b.avg);
  }

  function nearestColor(r, g, b, palette) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const dr = r - p[0];
      const dg = g - p[1];
      const db = b - p[2];
      const d = dr * dr * 2 + dg * dg * 4 + db * db; // 绿色权重高一些，更贴近人眼
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return palette[best];
  }

  /** 不抖动：直接映射到最近调色板色 */
  function mapNearest(img, palette) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const c = nearestColor(d[i], d[i + 1], d[i + 2], palette);
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
    }
  }

  /** Floyd–Steinberg 误差扩散 */
  function fsDither(img, palette) {
    const { width: w, height: h, data } = img;
    const buf = new Float32Array(w * h * 3);
    for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
      buf[j] = data[i];
      buf[j + 1] = data[i + 1];
      buf[j + 2] = data[i + 2];
    }
    const at = (x, y, k) => (y * w + x) * 3 + k;

    for (let y = 0; y < h; y++) {
      // 蛇形扫描：偶数行从左到右，奇数行从右到左，避免方向性条纹
      const ltr = y % 2 === 0;
      for (let step = 0; step < w; step++) {
        const x = ltr ? step : w - 1 - step;
        const j = at(x, y, 0);
        const r = buf[j];
        const g = buf[j + 1];
        const b = buf[j + 2];
        const c = nearestColor(r, g, b, palette);
        const i = (y * w + x) * 4;
        data[i] = c[0];
        data[i + 1] = c[1];
        data[i + 2] = c[2];
        const er = r - c[0];
        const eg = g - c[1];
        const eb = b - c[2];
        const push = (px, py, f) => {
          if (px < 0 || px >= w || py < 0 || py >= h) return;
          const k = at(px, py, 0);
          buf[k] += er * f;
          buf[k + 1] += eg * f;
          buf[k + 2] += eb * f;
        };
        const d = ltr ? 1 : -1;
        push(x + d, y, 7 / 16);
        push(x - d, y + 1, 3 / 16);
        push(x, y + 1, 5 / 16);
        push(x + d, y + 1, 1 / 16);
      }
    }
  }

  /** Bayer 4×4 有序抖动 */
  function bayerDither(img, palette) {
    const { width: w, height: h, data } = img;
    const spread = 48; // 阈值偏移幅度（0..255 空间）
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const t = BAYER4[y & 3][x & 3] / 16 - 0.5; // -0.5 .. 0.4375
        const off = t * spread;
        const c = nearestColor(data[i] + off, data[i + 1] + off, data[i + 2] + off, palette);
        data[i] = c[0];
        data[i + 1] = c[1];
        data[i + 2] = c[2];
      }
    }
  }

  // ---------------------------------------------------------------- 主流程

  let lastPalette = null;

  /** 把输出画布按整数倍放大到容器里，保持硬边（最近邻） */
  function fitOutput(dw, dh) {
    const wrap = el.outCanvas.parentElement;
    const cw = Math.max(120, wrap.clientWidth - 20);
    const maxH = Math.max(120, Math.round(window.innerHeight * 0.56));
    let s = Math.min(cw / dw, maxH / dh);
    if (s >= 1) s = Math.floor(s);
    el.outCanvas.style.width = `${Math.round(dw * s)}px`;
    el.outCanvas.style.height = `${Math.round(dh * s)}px`;
  }

  window.addEventListener("resize", () => {
    if (state.src) fitOutput(el.outCanvas.width, el.outCanvas.height);
  });

  function process() {
    if (!state.src) return;
    const sw = state.src.width;
    const sh = state.src.height;
    const dw = state.width;
    const dh = Math.max(1, Math.round((sh * dw) / sw));

    const t0 = performance.now();
    const down = state.sampling === "nearest"
      ? nearestDownsample(state.src, dw, dh)
      : boxDownsample(state.src, dw, dh);

    let palette = null;
    if (state.palette > 0) {
      palette = medianCut(down, state.palette);
      if (state.dither === "fs") fsDither(down, palette);
      else if (state.dither === "bayer") bayerDither(down, palette);
      else mapNearest(down, palette);
    }
    lastPalette = palette;

    el.outCanvas.width = dw;
    el.outCanvas.height = dh;
    el.outCanvas.getContext("2d").putImageData(down, 0, 0);
    fitOutput(dw, dh);

    const ms = Math.round(performance.now() - t0);
    el.outInfo.textContent = `${dw} × ${dh} px · ${ms} ms`;
    el.note.textContent = state.src.note || "";

    // 调色板色块
    if (palette) {
      el.swatches.innerHTML = palette
        .map((c) => `<i style="background:rgb(${c[0]},${c[1]},${c[2]})" title="rgb(${c.join(",")})"></i>`)
        .join("");
    } else {
      el.swatches.innerHTML = "";
    }
    el.exportBtn.disabled = false;
  }

  function showStage(hasImage) {
    el.stage.classList.toggle("hidden", !hasImage);
    el.empty.classList.toggle("show", !hasImage);
  }

  // ---------------------------------------------------------------- 载入图片

  function useSource(width, height, data, note) {
    state.src = { width, height, data, note };
    el.srcCanvas.width = width;
    el.srcCanvas.height = height;
    el.srcCanvas.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
    showStage(true);
    process();
  }

  function loadFromImage(img, name) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) return;
    const scale = w0 > MAX_SOURCE ? MAX_SOURCE / w0 : 1;
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const data = g.getImageData(0, 0, w, h).data;
    useSource(w, h, data, name ? `${name} · ${w}×${h}` : `${w}×${h}`);
  }

  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      el.note.textContent = "只支持图片文件";
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      loadFromImage(img, file.name);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      el.note.textContent = "图片读取失败";
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  // 示例图：用 Canvas 画一张日落
  function loadSample() {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 640;
    const g = c.getContext("2d");

    const sky = g.createLinearGradient(0, 0, 0, 430);
    sky.addColorStop(0, "#1d2a4f");
    sky.addColorStop(0.45, "#7a4a6a");
    sky.addColorStop(0.8, "#e08a5a");
    sky.addColorStop(1, "#f6c26b");
    g.fillStyle = sky;
    g.fillRect(0, 0, 960, 430);

    g.fillStyle = "#ffe2a0";
    g.beginPath();
    g.arc(660, 320, 72, 0, Math.PI * 2);
    g.fill();

    // 云
    g.fillStyle = "rgba(255, 220, 190, 0.35)";
    for (const [x, y, w, h] of [[120, 150, 240, 16], [300, 210, 180, 12], [520, 120, 220, 14], [700, 200, 160, 10]]) {
      g.beginPath();
      g.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
      g.fill();
    }

    // 远山
    g.fillStyle = "#3b2545";
    g.beginPath();
    g.moveTo(0, 430);
    g.lineTo(140, 320);
    g.lineTo(300, 430);
    g.lineTo(430, 360);
    g.lineTo(560, 430);
    g.closePath();
    g.fill();

    g.fillStyle = "#2b1b33";
    g.beginPath();
    g.moveTo(380, 430);
    g.lineTo(600, 300);
    g.lineTo(780, 430);
    g.lineTo(900, 350);
    g.lineTo(960, 430);
    g.closePath();
    g.fill();

    // 水面
    const water = g.createLinearGradient(0, 430, 0, 640);
    water.addColorStop(0, "#5a3a5c");
    water.addColorStop(0.5, "#2c2140");
    water.addColorStop(1, "#151226");
    g.fillStyle = water;
    g.fillRect(0, 430, 960, 210);

    // 水面上的落日倒影
    for (let i = 0; i < 12; i++) {
      const y = 440 + i * 16;
      const w = 150 - i * 9;
      g.fillStyle = `rgba(255, 214, 140, ${0.55 - i * 0.04})`;
      g.beginPath();
      g.ellipse(660, y, w / 2, 3.2, 0, 0, Math.PI * 2);
      g.fill();
    }

    // 飞鸟
    g.strokeStyle = "#1a1526";
    g.lineWidth = 3;
    for (const [x, y, s] of [[220, 170, 16], [270, 200, 11], [180, 220, 9]]) {
      g.beginPath();
      g.moveTo(x - s, y);
      g.quadraticCurveTo(x - s / 2, y - s * 0.6, x, y);
      g.quadraticCurveTo(x + s / 2, y - s * 0.6, x + s, y);
      g.stroke();
    }

    const data = g.getImageData(0, 0, 960, 640).data;
    useSource(960, 640, data, "示例图 · 960×640");
  }

  // ---------------------------------------------------------------- 导出

  function exportPng() {
    if (!state.src) return;
    const k = Number(el.exportScale.value) || 8;
    const src = el.outCanvas;
    const c = document.createElement("canvas");
    c.width = src.width * k;
    c.height = src.height * k;
    const g = c.getContext("2d");
    g.imageSmoothingEnabled = false;
    g.drawImage(src, 0, 0, c.width, c.height);
    c.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `pixelate_${src.width}px_x${k}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      el.note.textContent = `已导出 ${c.width}×${c.height} PNG`;
    }, "image/png");
  }

  // ---------------------------------------------------------------- 绑定

  function bindSegmented(node, onPick) {
    node.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-v]");
      if (!btn) return;
      node.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === btn));
      onPick(btn.dataset.v);
    });
  }

  bindSegmented(el.samplingSeg, (v) => {
    state.sampling = v;
    el.samplingHint.textContent = SAMPLING_HINT[v];
    process();
  });
  bindSegmented(el.ditherSeg, (v) => {
    state.dither = v;
    el.ditherHint.textContent = DITHER_HINT[v];
    process();
  });

  el.widthRange.addEventListener("input", () => {
    state.width = Number(el.widthRange.value);
    el.widthOut.textContent = `${state.width} px`;
    process();
  });

  function setPalette(n) {
    state.palette = n;
    el.paletteRange.value = String(n);
    el.paletteOut.textContent = n > 0 ? `${n} 色` : "保持原色";
    const off = n <= 0;
    el.ditherSeg.classList.toggle("disabled", off);
    el.ditherHint.textContent = off ? "关掉调色板时抖动不生效（没有量化误差可扩散）。" : DITHER_HINT[state.dither];
    process();
  }

  el.paletteRange.addEventListener("input", () => setPalette(Number(el.paletteRange.value)));
  el.paletteOff.addEventListener("click", () => setPalette(0));

  el.pickBtn = $("pickBtn");
  el.pickBtn2 = $("pickBtn2");
  el.sampleBtn = $("sampleBtn");
  el.sampleBtn2 = $("sampleBtn2");

  const pick = () => el.fileInput.click();
  el.pickBtn.addEventListener("click", pick);
  el.pickBtn2.addEventListener("click", pick);
  el.sampleBtn.addEventListener("click", loadSample);
  el.sampleBtn2.addEventListener("click", loadSample);
  el.fileInput.addEventListener("change", () => {
    const f = el.fileInput.files && el.fileInput.files[0];
    if (f) loadFile(f);
    el.fileInput.value = "";
  });
  el.exportBtn.addEventListener("click", exportPng);

  // 拖拽
  const dz = el.empty;
  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };
  ["dragenter", "dragover"].forEach((t) =>
    document.addEventListener(t, (e) => {
      stop(e);
      if (!state.src) dz.classList.add("drag");
    })
  );
  ["dragleave", "drop"].forEach((t) =>
    document.addEventListener(t, (e) => {
      stop(e);
      dz.classList.remove("drag");
    })
  );
  document.addEventListener("drop", (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  // 初始
  el.exportBtn.disabled = true;
  el.widthOut.textContent = "64 px";
  el.paletteOut.textContent = "16 色";
  el.samplingHint.textContent = SAMPLING_HINT.box;
  el.ditherHint.textContent = DITHER_HINT.none;
  showStage(false);

  // 调试 / 测试钩子：测试脚本可以直接调用算法函数
  window.__pixelate = {
    state,
    nearestDownsample,
    boxDownsample,
    medianCut,
    mapNearest,
    fsDither,
    bayerDither,
    process,
  };
}
