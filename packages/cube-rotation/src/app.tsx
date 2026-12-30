// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * app.tsx —— 页面外壳。
 *
 * React 只渲染一次 DOM 契约；挂载后画布、滑块读数、分段按钮与惯性动画都由
 * main.ts 的 mountCubeRotation() 接管，避免每帧经过 React。主题切换通过
 * MutationObserver 通知渲染器重读一次 getComputedStyle。
 */

import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider, ThemeSelect, registerServiceWorker } from '@toys/ui';
import { mountCubeRotation } from './main';
import '@toys/ui/styles.css';
import './styles.css';

function CubeRotationPage() {
  useEffect(() => {
    registerServiceWorker('../sw.js');
    const app = mountCubeRotation();
    const observer = new MutationObserver(() => app.refresh());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      observer.disconnect();
      app.dispose();
    };
  }, []);

  return (
    <>
      <header className="hero">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ▣
          </span>
          <div>
            <h1>立方体旋转</h1>
            <p className="sub">三维顶点与边面 · 模型/视图/投影矩阵 · 背面剔除 · 画家算法 · Z-buffer</p>
          </div>
        </div>
        <div className="hero-actions">
          <a className="toys-back" href="../">
            ← toys
          </a>
          <ThemeSelect />
        </div>
      </header>

      <main className="layout">
        <div className="main-col">
          <section className="card stage-card" aria-label="三维预览">
            <div className="toolbar">
              <div className="seg-wrap">
                <span className="seg-label">物体</span>
                <div className="segmented" id="shapeSeg" role="group" aria-label="三维物体">
                  <button type="button" data-shape="cube" className="on">
                    立方体
                  </button>
                  <button type="button" data-shape="tetrahedron">
                    四面体
                  </button>
                  <button type="button" data-shape="octahedron">
                    八面体
                  </button>
                  <button type="button" data-shape="torus">
                    环面
                  </button>
                  <button type="button" data-shape="cross">
                    交叉双板
                  </button>
                </div>
              </div>
              <div className="seg-wrap">
                <span className="seg-label">画法</span>
                <div className="segmented" id="drawSeg" role="group" aria-label="渲染画法">
                  <button type="button" data-draw="fill" className="on">
                    填充
                  </button>
                  <button type="button" data-draw="wire">
                    线框
                  </button>
                  <button type="button" data-draw="hybrid">
                    填充+线框
                  </button>
                </div>
              </div>
            </div>

            <div className="canvas-wrap" id="canvasWrap">
              <canvas id="cv" tabIndex={0} aria-label="三维物体画布：按住拖动旋转，方向键微调，滚轮缩放相机" />
              <div className="hud-stats" aria-live="off">
                <span>
                  顶点 <b id="st-verts">8</b>
                </span>
                <span>
                  面（可见/总） <b id="st-faces">3 / 6</b>
                </span>
                <span>
                  被剔除 <b id="st-culled">3</b>
                </span>
                <span>
                  绘制耗时 <b id="st-ms">0.0 ms</b>
                </span>
              </div>
              <div className="canvas-tip">按住拖动旋转 · 松手带惯性 · 滚轮缩放 · 方向键微调</div>
            </div>

            <p className="mode-note" id="modeNote" role="status" />
          </section>

          <section className="card matrix-card" aria-label="矩阵数值">
            <div className="card-head">
              <h2>实时矩阵数值（按行书写，内部列主序存储）</h2>
              <p className="hint">
                每个顶点：p<sub>clip</sub> = P · V · M · p<sub>model</sub>，随后做投影除法 (x/w, y/w, z/w)，最后映射到屏幕坐标。
              </p>
            </div>
            <div className="matrix-grid">
              <figure>
                <figcaption>M · 模型变换（Ry·Rx·Rz）</figcaption>
                <pre id="matM" className="mat" />
              </figure>
              <figure>
                <figcaption>V · 视图变换（lookAt）</figcaption>
                <pre id="matV" className="mat" />
              </figure>
              <figure>
                <figcaption>P · 投影变换</figcaption>
                <pre id="matP" className="mat" />
              </figure>
              <figure>
                <figcaption>MVP = P · V · M</figcaption>
                <pre id="matMVP" className="mat" />
              </figure>
            </div>
          </section>
        </div>

        <aside className="card panel" aria-label="参数面板">
          <h2>参数控制</h2>

          <section className="ctrl-group">
            <h3>消隐方案（两个独立开关）</h3>
            <div className="field">
              <span className="label">深度处理</span>
              <div className="segmented full" id="orderSeg" role="group" aria-label="深度处理方案">
                <button type="button" data-order="none">
                  不排序
                </button>
                <button type="button" data-order="painter" className="on">
                  画家算法
                </button>
                <button type="button" data-order="zbuffer">
                  Z-buffer
                </button>
              </div>
            </div>
            <label className="check">
              <input type="checkbox" id="chkBackface" defaultChecked />
              背面剔除（法线 · 视线 &gt; 0 才保留）
            </label>
            <p className="hint">「不排序 + 勾背面剔除」即纯背面剔除；「画家算法 + 勾背面剔除」是经典画家算法。</p>
          </section>

          <section className="ctrl-group">
            <h3>姿态欧拉角（先 roll、再 pitch、后 yaw）</h3>
            <div className="slider">
              <label htmlFor="s-yaw">
                偏航 yaw（绕 Y） <output id="v-yaw">32°</output>
              </label>
              <input type="range" id="s-yaw" min="-180" max="180" step="1" defaultValue="32" />
            </div>
            <div className="slider">
              <label htmlFor="s-pitch">
                俯仰 pitch（绕 X） <output id="v-pitch">-24°</output>
              </label>
              <input type="range" id="s-pitch" min="-180" max="180" step="1" defaultValue="-24" />
            </div>
            <div className="slider">
              <label htmlFor="s-roll">
                滚转 roll（绕 Z） <output id="v-roll">18°</output>
              </label>
              <input type="range" id="s-roll" min="-180" max="180" step="1" defaultValue="18" />
            </div>
          </section>

          <section className="ctrl-group">
            <h3>相机与投影</h3>
            <div className="field">
              <span className="label">投影方式</span>
              <div className="segmented full" id="projSeg" role="group" aria-label="投影方式">
                <button type="button" data-proj="perspective" className="on">
                  透视投影
                </button>
                <button type="button" data-proj="ortho">
                  正交投影
                </button>
              </div>
            </div>
            <div className="slider">
              <label htmlFor="s-fov">
                视场角 FOV <output id="v-fov">45°</output>
              </label>
              <input type="range" id="s-fov" min="20" max="100" step="1" defaultValue="45" />
            </div>
            <div className="slider">
              <label htmlFor="s-dist">
                相机距离 <output id="v-dist">6.8</output>
              </label>
              <input type="range" id="s-dist" min="3.5" max="14" step="0.1" defaultValue="6.8" />
            </div>
            <p className="hint">切到正交时取景半高取 camDist·tan(FOV/2)，物体大小不突变，只消失近大远小。</p>
          </section>

          <section className="ctrl-group">
            <h3>显示与实验动作</h3>
            <label className="check">
              <input type="checkbox" id="chkSpin" defaultChecked />
              自动旋转
            </label>
            <label className="check">
              <input type="checkbox" id="chkAxes" defaultChecked />
              显示局部坐标轴 X / Y / Z
            </label>
            <label className="check">
              <input type="checkbox" id="chkLabels" />
              显示面编号（观察绘制顺序）
            </label>
            <label className="check">
              <input type="checkbox" id="chkHidden" defaultChecked />
              隐藏边用虚线标出（线框辅助）
            </label>
            <div className="btn-row">
              <button type="button" className="btn" id="b-reset">
                重置姿态与相机
              </button>
              <button type="button" className="btn accent" id="b-iso" title="切换正交投影并摆到正等轴测角，三根坐标轴投影等长">
                正等轴测视角
              </button>
            </div>
          </section>
        </aside>
      </main>

      <section className="theory" aria-label="算法对照说明">
        <article className="card">
          <h2>三种消隐方案：优劣与适用场景</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>方案</th>
                  <th>核心判据</th>
                  <th>优点</th>
                  <th>失效 / 不适用场景</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>背面剔除</td>
                  <td>面法线与视线方向点积 ≤ 0 直接丢弃</td>
                  <td>O(面数) 零排序开销；对闭合凸体一步消掉全部不可见面（约一半）</td>
                  <td>只解决「画不画背面」，不解决「谁先谁后」：凹物体、相交面仍会错序；单面开放纸片背面会凭空消失</td>
                </tr>
                <tr>
                  <td>画家算法</td>
                  <td>按面中心深度从远到近排序后依次覆盖</td>
                  <td>实现极简；面不交叉且深度跨度小（如凸多面体）时结果完全正确</td>
                  <td>凹物体局部重叠（环面）、互相贯穿的面（交叉双板）、循环遮挡（A 压 B、B 压 C、C 压 A）无正确全局顺序；半透明混合也受限</td>
                </tr>
                <tr>
                  <td>Z-buffer</td>
                  <td>逐像素比较插值后的深度值，近者胜</td>
                  <td>无需全局排序；正确处理相交面与凹物体；与绘制顺序无关</td>
                  <td>额外深度内存与逐像素光栅化开销；半透明物体不能直接比深度丢弃（需先画不透明再按序混合）；精度不足时共面闪烁（z-fighting）</td>
                </tr>
              </tbody>
            </table>
          </div>
        </article>
        <article className="card tips-card">
          <h2>课堂演示路线建议</h2>
          <ol>
            <li>
              选<strong>立方体</strong>：切「透视 / 正交」并调 FOV 与相机距离，看近大远小如何随 FOV 改变；点「正等轴测视角」看正交投影三轴等长。
            </li>
            <li>
              在<strong>立方体</strong>上勾掉背面剔除，开线框 + 隐藏边虚线：观察背面法线点积为负、被剔掉后剩下的边如何连成正面轮廓。
            </li>
            <li>
              选<strong>环面</strong>，保持「画家算法 + 背面剔除 + 填充」：转到两圈重叠的角度，按面编号打开可看到远处的面后画盖住近处；切「Z-buffer」立即恢复正常。
            </li>
            <li>
              选<strong>交叉双板</strong>：两块薄板互相贯穿，任何按面平均深度排序的画家算法都无法同时满足两块板的交线两侧，只有 Z-buffer 能逐像素切开交线。
            </li>
          </ol>
        </article>
      </section>

      <footer className="foot">
        <span>计算机图形学 · 实验五：立方体旋转与三维构建原理</span>
        <span>纯手写矩阵与软件 Z-buffer · Canvas 2D 绘制 · 不依赖 WebGL</span>
      </footer>
    </>
  );
}

function mount(): void {
  const host = document.getElementById('root');
  if (!host) throw new Error('页面缺少 #root');
  createRoot(host).render(
    <ThemeProvider>
      <CubeRotationPage />
    </ThemeProvider>,
  );
}

mount();
