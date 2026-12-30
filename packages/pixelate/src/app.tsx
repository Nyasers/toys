// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * app.tsx —— 页面外壳。
 *
 * React 只渲染一次 DOM；挂载之后画布、参数与交互都由 app.js 的
 * mountPixelate() 接管，不再经过 React。
 */

import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider, ThemeSelect, registerServiceWorker } from '@toys/ui';
import { mountPixelate } from './logic';
import '@toys/ui/styles.css';
import './styles.css';

function PixelatePage() {
  useEffect(() => {
    registerServiceWorker('../sw.js');
    return mountPixelate();
  }, []);

  return (
    <>
      <header className="hero">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ▦
          </span>
          <div>
            <h1>像素画工坊</h1>
            <p className="sub">把照片变成像素画 · 下采样 · 调色板 · 抖动</p>
          </div>
        </div>
        <div className="hero-tags">
          <a className="toys-back" href="../">
            ← toys
          </a>
          <ThemeSelect />
        </div>
      </header>

      <main className="layout">
        <section className="workspace" aria-label="预览与导出">
          <div className="stage" id="stage">
            <figure className="frame">
              <figcaption>原图</figcaption>
              <div className="canvas-wrap">
                <canvas id="srcCanvas" width={16} height={12}></canvas>
              </div>
            </figure>
            <figure className="frame frame-out">
              <figcaption>
                像素画 <span id="outInfo" className="muted"></span>
              </figcaption>
              <div className="canvas-wrap">
                <canvas id="outCanvas" width={16} height={12}></canvas>
              </div>
            </figure>
          </div>

          <div className="empty" id="empty">
            <p className="empty-title">还没有图片</p>
            <p className="empty-sub">把图片拖进来，或者点下面的按钮</p>
            <div className="empty-actions">
              <button className="btn primary" id="pickBtn">
                选择图片
              </button>
              <button className="btn" id="sampleBtn">
                用示例图试试
              </button>
            </div>
          </div>

          <div className="actions">
            <button className="btn primary" id="pickBtn2">
              选择图片
            </button>
            <button className="btn" id="sampleBtn2">
              示例图
            </button>
            <button className="btn accent" id="exportBtn">
              导出 PNG
            </button>
            <label className="select-label">
              导出倍率
              <select id="exportScale" defaultValue="8">
                <option value="4">×4</option>
                <option value="8">×8</option>
                <option value="16">×16</option>
              </select>
            </label>
            <span className="note" id="note" role="status"></span>
          </div>
          <input type="file" id="fileInput" accept="image/*" hidden />
        </section>

        <aside className="panel" aria-label="参数">
          <h2>参数</h2>

          <div className="control">
            <label htmlFor="widthRange">
              输出宽度 <output id="widthOut">64 px</output>
            </label>
            <input type="range" id="widthRange" min="16" max="192" step="4" defaultValue="64" />
            <p className="hint">越小越像像素画；宽度 = 最终像素列数</p>
          </div>

          <div className="control">
            <span className="label">下采样</span>
            <div className="segmented" id="samplingSeg" role="group">
              <button data-v="box" className="on">
                面积平均
              </button>
              <button data-v="nearest">最近邻</button>
            </div>
            <p className="hint" id="samplingHint">
              面积平均：每个目标像素取其覆盖区域的平均色，先滤波再采样，不混叠。
            </p>
          </div>

          <div className="control">
            <label htmlFor="paletteRange">
              调色板 <output id="paletteOut">16 色</output>
            </label>
            <div className="row">
              <input type="range" id="paletteRange" min="0" max="64" step="1" defaultValue="16" />
              <button className="btn mini" id="paletteOff" title="关掉量化，保持原色">
                关
              </button>
            </div>
            <p className="hint">中位切分：把像素集按最长颜色轴对半切，直到 N 个盒子，取每盒平均色。</p>
            <div className="swatches" id="swatches" aria-label="调色板色块"></div>
          </div>

          <div className="control">
            <span className="label">抖动</span>
            <div className="segmented" id="ditherSeg" role="group">
              <button data-v="none" className="on">
                无
              </button>
              <button data-v="fs">Floyd–Steinberg</button>
              <button data-v="bayer">Bayer 4×4</button>
            </div>
            <p className="hint" id="ditherHint">
              关掉调色板时抖动不生效。误差扩散把量化误差传给右边和下边的像素。
            </p>
          </div>
        </aside>
      </main>

      <footer className="foot">
        <span>计算机图形学 · 综合项目</span>
        <span>全部计算在浏览器本地完成，图片不会上传</span>
      </footer>
    </>
  );
}

function mount(): void {
  const host = document.getElementById('root');
  if (!host) throw new Error('页面缺少 #root');
  createRoot(host).render(
    <ThemeProvider>
      <PixelatePage />
    </ThemeProvider>,
  );
}

mount();
