// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Nyasers

/*
 * app.tsx —— React 页面外壳。
 *
 * React 负责控件与布局；每帧的矩阵、三角形光栅化和三幅 Canvas 的绘制都由
 * engine.ts 接管，滑块通过 updateSettings 把新参数推给它。
 */

import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider, ThemeSelect, registerServiceWorker } from '@toys/ui';
import {
  DEFAULT_SETTINGS,
  mountShading,
  type ShadingController,
  type ShadingSettings,
} from './engine';
import '@toys/ui/styles.css';
import './styles.css';

interface RangeControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  digits?: number;
  unit?: string;
  hint?: string;
  onChange: (value: number) => void;
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  digits = 2,
  unit = '',
  hint,
  onChange,
}: RangeControlProps) {
  return (
    <div className="control">
      <label>
        <span>{label}</span>
        <output>
          {value.toFixed(digits)}
          {unit}
        </output>
      </label>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(ev) => onChange(Number(ev.currentTarget.value))}
      />
      {hint ? <p className="hint">{hint}</p> : null}
    </div>
  );
}

const MODEL_CARDS = [
  {
    title: 'Flat 平面着色',
    tag: '面片法线 · 面内同色',
    note: '同一个三角形里所有像素颜色完全相同，低细分时阶梯块感最强。',
  },
  {
    title: 'Gouraud 古洛着色',
    tag: '顶点光照 · 颜色插值',
    note: '只在顶点算光照再插值颜色；高光落在面片内部时容易被漏掉。',
  },
  {
    title: 'Phong 冯氏着色',
    tag: '法线插值 · 逐像素光照',
    note: '插值的是法线并逐像素归一化、算光照，曲面上的高光最连续。',
  },
] as const;

function ShadingPage() {
  const [settings, setSettings] = useState<ShadingSettings>(DEFAULT_SETTINGS);
  const [pixelated, setPixelated] = useState(false);
  const settingsRef = useRef<ShadingSettings>(DEFAULT_SETTINGS);
  const controllerRef = useRef<ShadingController | null>(null);
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([null, null, null]);
  const statsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    registerServiceWorker('../sw.js');
    const canvases = canvasRefs.current;
    if (!canvases[0] || !canvases[1] || !canvases[2]) return;
    const controller = mountShading(
      [canvases[0], canvases[1], canvases[2]],
      settingsRef.current,
      statsRef.current,
    );
    controllerRef.current = controller;

    // Canvas 读不到 CSS 变量：只在 data-theme 属性变化时重读一次计算样式。
    const observer = new MutationObserver(() => controller.refreshPalette());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    return () => {
      observer.disconnect();
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  const applySettings = (patch: Partial<ShadingSettings>): void => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    controllerRef.current?.updateSettings(next);
  };

  return (
    <>
      <header className="hero">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            ❖
          </span>
          <div>
            <h1>四叶风车着色</h1>
            <p className="sub">Flat · Gouraud · Phong 软件光栅对照 · 同一条法线的三种答法</p>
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
        <section className="workspace" aria-label="三种着色模型实时对照">
          <div className="stage-bar">
            <div className="stats" ref={statsRef} aria-live="off">
              正在初始化软件光栅器…
            </div>
            <div className="toolbar">
              <button type="button" className="btn" onClick={() => applySettings({ paused: !settings.paused })}>
                {settings.paused ? '继续旋转' : '暂停旋转'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  applySettings({
                    subdivision: 3,
                    cup: 0.44,
                    specular: 0.85,
                    shininess: 36,
                    azimuth: 30,
                    elevation: 24,
                  });
                }}
              >
                低细分看面片
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  applySettings({
                    subdivision: 14,
                    cup: 0.36,
                    specular: 1.25,
                    shininess: 96,
                    ambient: 0.12,
                    diffuse: 0.62,
                    azimuth: -28,
                    elevation: 30,
                  });
                }}
              >
                高光挑战
              </button>
            </div>
          </div>

          <div className={`model-grid${pixelated ? ' pixelated' : ''}`}>
            {MODEL_CARDS.map((card, index) => (
              <figure className="model-card" key={card.title}>
                <figcaption>
                  <strong>{card.title}</strong>
                  <span>{card.tag}</span>
                </figcaption>
                <div className="canvas-wrap">
                  <canvas
                    ref={(el) => {
                      canvasRefs.current[index] = el;
                    }}
                    aria-label={`${card.title}效果，拖动可旋转视角`}
                  />
                </div>
                <p className="model-note">{card.note}</p>
              </figure>
            ))}
          </div>

          <p className="gesture-hint">
            在任意画布上拖动旋转视角（三幅视角始终同步），双击复位视角。右上角罗盘箭头指向光源 L。
          </p>

          <section className="formula-grid" aria-label="着色公式速查">
            <article>
              <h3>Flat：一个面片算一次</h3>
              <p><code>Nf = normalize((P₁−P₀)×(P₂−P₀))</code></p>
              <p>三角面内部几何法线恒定，颜色自然平坦；分片越多越接近光滑，但三角形开销随之上升。</p>
            </article>
            <article>
              <h3>Gouraud：颜色沿三角形插值</h3>
              <p><code>I = (1−u−v)I₀ + uI₁ + vI₂</code></p>
              <p>顶点处先算完整光照（包括高光）再插值 RGB。高光峰值若落在顶点之间，插值结果会变钝、变暗。</p>
            </article>
            <article>
              <h3>Phong：法线插值后再算光</h3>
              <p><code>N = normalize((1−u−v)N₀ + uN₁ + vN₂)</code></p>
              <p>每个像素都有新法线，再用 Lambert 漫反射与 <code>max(0,R·V)ⁿ</code> 算高光，所以高光边界清晰。</p>
            </article>
          </section>

          <details className="notes-card">
            <summary>三种模型各自的优劣与适用场景</summary>
            <ul>
              <li><strong>Flat</strong>：成本最低（每面一次光照），天然适合水晶、低多边形（low-poly）美术与展示分面结构的机械模型；光滑曲面需要很多面才不虚。</li>
              <li><strong>Gouraud</strong>：光照在顶点阶段完成，片元阶段只做颜色插值，适合顶点少、以漫反射为主或光照简单的实时场景。短板除了高光丢失，还有插值颜色在相邻三角形二阶导不连续造成的<strong>马赫带</strong>（明暗交界处的假轮廓线）。</li>
              <li><strong>Phong</strong>：像素成本高（每像素归一化、点积和幂运算），但能表现小半径镜面高光与平滑曲率，适合金属、塑料、陶瓷等高光材质；现代 GPU 的逐像素着色器做的就是这件事。</li>
            </ul>
          </details>
        </section>

        <aside className="panel" aria-label="光照与几何参数">
          <h2>光照方向</h2>
          <RangeControl
            label="方位角"
            value={settings.azimuth}
            min={-180}
            max={180}
            step={1}
            digits={0}
            unit="°"
            onChange={(azimuth) => applySettings({ azimuth })}
          />
          <RangeControl
            label="高度角"
            value={settings.elevation}
            min={-80}
            max={80}
            step={1}
            digits={0}
            unit="°"
            hint="0° 在模型侧平面内，正值抬高光源；负值从下方打光。"
            onChange={(elevation) => applySettings({ elevation })}
          />

          <h2>光照模型系数</h2>
          <RangeControl
            label="环境光 Ka"
            value={settings.ambient}
            min={0}
            max={0.6}
            step={0.01}
            onChange={(ambient) => applySettings({ ambient })}
          />
          <RangeControl
            label="漫反射 Kd"
            value={settings.diffuse}
            min={0}
            max={1.2}
            step={0.01}
            onChange={(diffuse) => applySettings({ diffuse })}
          />
          <RangeControl
            label="镜面高光 Ks"
            value={settings.specular}
            min={0}
            max={1.5}
            step={0.05}
            onChange={(specular) => applySettings({ specular })}
          />
          <RangeControl
            label="高光指数 n"
            value={settings.shininess}
            min={2}
            max={128}
            step={1}
            digits={0}
            hint="n 越大高光斑越小、越锐利。把 n 调高、细分调低，最容易看到 Gouraud 丢失高光。"
            onChange={(shininess) => applySettings({ shininess })}
          />

          <h2>几何与动画</h2>
          <RangeControl
            label="网格细分（每叶 u×v）"
            value={settings.subdivision}
            min={2}
            max={24}
            step={1}
            digits={0}
            hint="调小面片变大，三种模型的分歧随之放大；调到 2 试试。"
            onChange={(subdivision) => applySettings({ subdivision })}
          />
          <RangeControl
            label="叶面弯曲"
            value={settings.cup}
            min={0}
            max={0.65}
            step={0.01}
            hint="拉到接近 0 时叶片接近平面，三种着色会逐渐趋同。"
            onChange={(cup) => applySettings({ cup })}
          />
          <RangeControl
            label="自转速度"
            value={settings.speed}
            min={0}
            max={1.2}
            step={0.01}
            unit=" 圈/秒"
            onChange={(speed) => applySettings({ speed })}
          />

          <h2>显示</h2>
          <label className="check-row">
            <input
              type="checkbox"
              checked={settings.wireframe}
              onChange={(ev) => applySettings({ wireframe: ev.currentTarget.checked })}
            />
            <span>叠加三角形线框</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={pixelated}
              onChange={(ev) => setPixelated(ev.currentTarget.checked)}
            />
            <span>硬边放大（查看 256² 像素颗粒）</span>
          </label>

          <div className="panel-actions">
            <button type="button" className="btn primary" onClick={() => controllerRef.current?.resetView()}>
              复位视角
            </button>
            <button type="button" className="btn" onClick={() => applySettings(DEFAULT_SETTINGS)}>
              恢复默认参数
            </button>
          </div>
        </aside>
      </main>

      <footer className="foot">
        <span>计算机图形学实验 3 · 四叶风车着色</span>
        <span>CPU 三角形光栅化 + 深度缓冲 · 无 WebGL / 无画布渐变近似</span>
      </footer>
    </>
  );
}

function mount(): void {
  const host = document.getElementById('root');
  if (!host) throw new Error('页面缺少 #root');
  createRoot(host).render(
    <ThemeProvider>
      <ShadingPage />
    </ThemeProvider>,
  );
}

mount();
