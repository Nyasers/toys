// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * app.tsx —— 页面外壳。
 *
 * React 只渲染一次 DOM（id 即 main.ts 的契约），挂载后由 mountBezierSphere()
 * 接管交互与 Canvas 绘制。主题变化通过 MutationObserver 通知 Canvas 重读色板。
 */

import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider, ThemeSelect, registerServiceWorker } from '@toys/ui';
import { mountBezierSphere } from './main';
import '@toys/ui/styles.css';
import './styles.css';

function BezierSpherePage() {
  useEffect(() => {
    registerServiceWorker('../sw.js');
    const handle = mountBezierSphere();
    // Canvas 读不到 CSS var()：主题变了才重读一次 getComputedStyle，不进渲染循环。
    const observer = new MutationObserver(() => handle.refresh());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      observer.disconnect();
      handle.dispose();
    };
  }, []);

  return (
    <>
      <header className="hero">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ◉
          </span>
          <div>
            <h1>Bezier 三维球体</h1>
            <p className="sub">双三次 Bezier 曲面片 · de Casteljau 求值 · 球体构建算法对照</p>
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
        <div className="main-col">
          <section className="workspace" aria-label="球体预览">
            <div className="stage-bar">
              <div className="seg-group" role="group" aria-label="球体构建方式">
                <button type="button" id="algo-bezier" className="seg-btn on">
                  Bezier 曲面球
                </button>
                <button type="button" id="algo-uv" className="seg-btn">
                  经纬 UV 球
                </button>
                <button type="button" id="algo-ico" className="seg-btn">
                  二十面体细分球
                </button>
              </div>
              <span className="stage-badge" id="stage-badge">
                Bezier 曲面球
              </span>
            </div>

            <div className="stage" id="stage">
              <canvas id="cv" aria-label="三维球体画布，按住拖动可旋转" />
            </div>

            <div className="stats">
              <div className="stat">
                <span>三角形面数</span>
                <b id="ro-tris">768</b>
              </div>
              <div className="stat">
                <span>采样顶点数</span>
                <b id="ro-verts">486</b>
              </div>
              <div className="stat wide">
                <span>相对单位球径向偏差</span>
                <b id="ro-err">0.022%（曲面片固有逼近误差）</b>
              </div>
            </div>
          </section>

          <section className="compare-card" aria-label="球体构建算法对照">
            <h2>三种球体构建方式怎么选</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>维度</th>
                    <th>Bezier 曲面球（6 片）</th>
                    <th>经纬 UV 球</th>
                    <th>正二十面体细分球</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>极点 / 退化</td>
                    <td>无特例极点，但 8 个立方体角点处 3 片相交</td>
                    <td>两极退化：经线汇聚，极点一圈顶点重合、三角形细长</td>
                    <td>无极点；仅 12 个原二十面体顶点为五度（周围 5 个三角形），其余六度</td>
                  </tr>
                  <tr>
                    <td>网格均匀性</td>
                    <td>片内参数均匀，靠近角点处略拉伸；片边界完全对齐</td>
                    <td>最差：赤道疏、两极密，纬度越高周长越短但经线数不变</td>
                    <td>最好：三角形形状与面积最接近全等，随细分各向同性加密</td>
                  </tr>
                  <tr>
                    <td>控制点 / 顶点成本</td>
                    <td>6 × 16 = 96 个控制点（边界共享后更少），位置不必在球面上</td>
                    <td>(N+1) × (2N+1) 个顶点，包含两极的大量重合冗余点</td>
                    <td>顶点全在球面上、无冗余；但层级每 +1，面数 ×4 增长极快</td>
                  </tr>
                  <tr>
                    <td>光滑度</td>
                    <td>片内解析 C² 光滑；边界共享控制点保证无裂缝，切向近似连续</td>
                    <td>极点附近法向剧烈变化，三角形窄长易产生明暗条纹</td>
                    <td>数学上分片平面（细分越多越逼近）；配平滑顶点法向即显光滑</td>
                  </tr>
                  <tr>
                    <td>适用场景</td>
                    <td>CAD / 曲面造型、需要精确局部编辑控制点与紧凑存储</td>
                    <td>纹理贴图（经纬 UV 天然对应贴图坐标）、地形与简单渲染</td>
                    <td>物理仿真球面网格、球面细分地形、对均匀采样要求高的场合</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <aside className="panel" aria-label="参数面板">
          <h2>参数与显示</h2>

          <div className="control">
            <label htmlFor="s-seg">
              细分级别 <output id="v-seg">8</output>
            </label>
            <input type="range" id="s-seg" min="2" max="24" step="1" defaultValue="8" />
            <p className="hint">Bezier：每片 u/v 方向分段数（2N² 个三角形/片）；对照模式下含义见读数。</p>
          </div>

          <div className="control">
            <label htmlFor="s-speed">
              转速 <output id="v-speed">0.12 圈/秒</output>
            </label>
            <input type="range" id="s-speed" min="-0.6" max="0.6" step="0.01" defaultValue="0.12" />
          </div>

          <div className="control">
            <span className="label">表面绘制</span>
            <div className="seg-group full" role="group" aria-label="绘制方式">
              <button type="button" data-draw="both" className="seg-btn on">
                填充+线框
              </button>
              <button type="button" data-draw="fill" className="seg-btn">
                纯填充
              </button>
              <button type="button" data-draw="wire" className="seg-btn">
                纯线框
              </button>
            </div>
          </div>

          <div className="btn-grid">
            <button type="button" id="b-ctrl" className="btn">
              控制点网格
            </button>
            <button type="button" id="b-pause" className="btn">
              暂停
            </button>
            <button type="button" id="b-reset" className="btn span2">
              重置视角
            </button>
          </div>
          <p className="hint">「控制点网格」在 Bezier 模式下可用：点与连线是控制网，曲面本身一般不穿过内部控制点。</p>

          <div className="desc-box">
            <h3>当前方法</h3>
            <p id="ro-desc"></p>
          </div>

          <div className="tip-box">
            <p>
              <b>操作提示：</b>按住画布拖动即可旋转视角。切到「经纬 UV 球」并调低细分级别，转到南北极看经线汇聚；切到「Bezier 曲面球」打开「控制点网格」，能看到控制点悬在球面外「提」着曲面。
            </p>
          </div>
        </aside>
      </main>

      <footer className="foot">
        <span>计算机图形学 · 实验 6 · Bezier 三维球体</span>
        <span>纯 Canvas 2D + de Casteljau 实时求值 · 配色跟随主题</span>
      </footer>

      <div className="fatal" id="fatal" hidden>
        <h2>无法初始化</h2>
        <p id="fatalText" />
      </div>
    </>
  );
}

function mount(): void {
  const host = document.getElementById('root');
  if (!host) throw new Error('页面缺少 #root');
  createRoot(host).render(
    <ThemeProvider>
      <BezierSpherePage />
    </ThemeProvider>,
  );
}

mount();
