// /components/home/PyramidNavigator.tsx
'use client';

import React from 'react';
import Link from 'next/link';

const VB_X = 40;
const VB_Y = 34;
const VBW = 920;
const VBH = 730;

const TRI = {
  apex: { x: 500, y: 40 },
  left: { x: 60, y: 760 },
  right: { x: 940, y: 760 },
  div1Ratio: 0.34,
  div2Ratio: 0.66,
  lineInset: 1,
  label: {
    size: 41,
    weight: 700,
    trackEm: 0.05,
    midYOffset: 20,
    botYOffset: 16,
  },
  stroke: {
    boundary: { w: 1.6, color: 'rgba(15,28,38,0.88)' },
    divider: { w: 1.35, color: 'rgba(15,28,38,0.65)' },
  },
};

const LAYER_FILLS = {
  top: '#F5F8FB',
  mid: '#EAF0F6',
  bot: '#DCE6EF',
};

const FLOW_COLOR = '#3E6185';
const CAPSULE = { w: 152, h: 38, fontSize: 31 };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TRI_H = TRI.right.y - TRI.apex.y;
const Y_DIV1 = TRI.apex.y + TRI_H * TRI.div1Ratio;
const Y_DIV2 = TRI.apex.y + TRI_H * TRI.div2Ratio;

const xOnEdge = (p1: { x: number; y: number }, p2: { x: number; y: number }, y: number) => {
  const t = (y - p1.y) / (p2.y - p1.y);
  return lerp(p1.x, p2.x, t);
};

const xLeftAt = (y: number) => xOnEdge(TRI.apex, TRI.left, y);
const xRightAt = (y: number) => xOnEdge(TRI.apex, TRI.right, y);

const Y_L_TOP = 156;
const Y_L_MID = (Y_DIV1 + Y_DIV2) / 2 + TRI.label.midYOffset;
const Y_L_BOT = (Y_DIV2 + TRI.right.y) / 2 + TRI.label.botYOffset;

const stageLinks = [
  { href: '/stage1', label: 'STAGE1｜会社の現状はどうか', title: '企業価値分析', cx: 500, cy: 189 },
  { href: '/stage2', label: 'STAGE2｜会社は何を目指すのか', title: '全社戦略', cx: 500, cy: 237 },
  { href: '/cascade', label: 'STAGE3｜各部門の役割は何か', title: '事業・部門別戦略', cx: 500, cy: 461 },
  { href: '/okr', label: 'STAGE4｜現場は何をするのか', title: '実行計画策定', cx: 500, cy: 691 },
];

const FLOW_ARROWS = [
  { x: 500, startY: 264, tipY: 382 },
  { x: 500, startY: 486, tipY: 618 },
];

const toPct = (x: number, y: number, w: number, h: number) => ({
  left: `${((x - VB_X) / VBW) * 100}%`,
  top: `${((y - VB_Y) / VBH) * 100}%`,
  width: `${(w / VBW) * 100}%`,
  height: `${(h / VBH) * 100}%`,
});

const stageGuide = [
  {
    stage: 'STAGE1',
    href: '/stage1',
    layer: 'TOP',
    title: '会社の現状はどうか',
    subtitle: '企業価値分析',
    description: '業績・資本効率・成長課題を整理し、変えるべき点を明らかにします。',
    owner: '主に：経営層・財務責任者',
  },
  {
    stage: 'STAGE2',
    href: '/stage2',
    layer: 'TOP',
    title: '会社は何を目指すのか',
    subtitle: '全社戦略',
    description: '会社の方向性、重点テーマ、目指す成果を定めます。',
    owner: '主に：経営陣・事業責任者',
  },
  {
    stage: 'STAGE3',
    href: '/cascade',
    layer: 'MIDDLE',
    title: '各部門の役割は何か',
    subtitle: '事業・部門別戦略',
    description: '全社戦略を、各事業・部門の役割と重点テーマに展開します。',
    owner: '主に：部門長・マネージャー',
  },
  {
    stage: 'STAGE4',
    href: '/okr',
    layer: 'BOTTOM',
    title: '現場は何をするのか',
    subtitle: '実行計画策定',
    description: '戦略とKPIを、現場が実行できる具体的な行動計画に落とし込みます。',
    owner: '主に：プロジェクト責任者・現場担当者',
  },
];

export default function PyramidNavigator() {
  return (
    <div className="relative mx-auto w-full max-w-6xl">
      <div className="hidden xl:block">
        <div className="relative mx-auto w-full max-w-[440px]">
          <svg
            viewBox={`${VB_X} ${VB_Y} ${VBW} ${VBH}`}
            className="block h-auto w-full"
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            <polygon
              points={[
                `${TRI.apex.x},${TRI.apex.y}`,
                `${xRightAt(Y_DIV1)},${Y_DIV1}`,
                `${xLeftAt(Y_DIV1)},${Y_DIV1}`,
              ].join(' ')}
              fill={LAYER_FILLS.top}
            />
            <polygon
              points={[
                `${xLeftAt(Y_DIV1)},${Y_DIV1}`,
                `${xRightAt(Y_DIV1)},${Y_DIV1}`,
                `${xRightAt(Y_DIV2)},${Y_DIV2}`,
                `${xLeftAt(Y_DIV2)},${Y_DIV2}`,
              ].join(' ')}
              fill={LAYER_FILLS.mid}
            />
            <polygon
              points={[
                `${xLeftAt(Y_DIV2)},${Y_DIV2}`,
                `${xRightAt(Y_DIV2)},${Y_DIV2}`,
                `${TRI.right.x},${TRI.right.y}`,
                `${TRI.left.x},${TRI.left.y}`,
              ].join(' ')}
              fill={LAYER_FILLS.bot}
            />

            <polygon
              points={`${TRI.apex.x},${TRI.apex.y} ${TRI.left.x},${TRI.left.y} ${TRI.right.x},${TRI.right.y}`}
              fill="transparent"
              stroke={TRI.stroke.boundary.color}
              strokeWidth={TRI.stroke.boundary.w}
            />

            <line
              x1={xLeftAt(Y_DIV1) + TRI.lineInset}
              y1={Y_DIV1}
              x2={xRightAt(Y_DIV1) - TRI.lineInset}
              y2={Y_DIV1}
              stroke={TRI.stroke.divider.color}
              strokeWidth={TRI.stroke.divider.w}
            />
            <line
              x1={xLeftAt(Y_DIV2) + TRI.lineInset}
              y1={Y_DIV2}
              x2={xRightAt(Y_DIV2) - TRI.lineInset}
              y2={Y_DIV2}
              stroke={TRI.stroke.divider.color}
              strokeWidth={TRI.stroke.divider.w}
            />

            <text
              x={TRI.apex.x}
              y={Y_L_TOP}
              textAnchor="middle"
              fontSize={TRI.label.size}
              fontWeight={TRI.label.weight}
              fill="#0f172a"
              style={{ letterSpacing: `${TRI.label.trackEm}em` }}
            >
              TOP
            </text>
            <text
              x={TRI.apex.x}
              y={Y_L_MID}
              textAnchor="middle"
              fontSize={TRI.label.size}
              fontWeight={TRI.label.weight}
              fill="#0f172a"
              style={{ letterSpacing: `${TRI.label.trackEm}em` }}
            >
              MIDDLE
            </text>
            <text
              x={TRI.apex.x}
              y={Y_L_BOT}
              textAnchor="middle"
              fontSize={TRI.label.size}
              fontWeight={TRI.label.weight}
              fill="#0f172a"
              style={{ letterSpacing: `${TRI.label.trackEm}em` }}
            >
              BOTTOM
            </text>

            {FLOW_ARROWS.map((arrow) => (
              <g key={arrow.tipY}>
                <line
                  x1={arrow.x}
                  y1={arrow.startY}
                  x2={arrow.x}
                  y2={arrow.tipY - 18}
                  stroke={FLOW_COLOR}
                  strokeWidth={3}
                  strokeLinecap="round"
                />
                <polygon
                  points={`${arrow.x - 10},${arrow.tipY - 18} ${arrow.x + 10},${arrow.tipY - 18} ${arrow.x},${arrow.tipY}`}
                  fill={FLOW_COLOR}
                />
              </g>
            ))}

            {stageLinks.map((item) => (
              <g key={item.href}>
                <rect
                  x={item.cx - CAPSULE.w / 2}
                  y={item.cy - CAPSULE.h / 2}
                  width={CAPSULE.w}
                  height={CAPSULE.h}
                  rx={CAPSULE.h / 2}
                  fill="#ffffff"
                  stroke={TRI.stroke.divider.color}
                  strokeWidth={1.3}
                />
                <text
                  x={item.cx}
                  y={item.cy}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={CAPSULE.fontSize}
                  fontWeight={700}
                  fill="#172C43"
                  style={{ letterSpacing: '0.04em' }}
                >
                  {item.label.split('｜')[0]}
                </text>
              </g>
            ))}
          </svg>

          <div className="absolute inset-0">
            {stageLinks.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                prefetch
                title={item.title}
                aria-label={item.label}
                className="absolute rounded-full transition-colors hover:bg-bluegray-light/40 hover:ring-2 hover:ring-bluegray focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
                style={toPct(item.cx - CAPSULE.w / 2, item.cy - CAPSULE.h / 2, CAPSULE.w, CAPSULE.h)}
              />
            ))}
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-neutral-200 bg-neutral-50/70 p-5">
          <div className="text-[12px] font-semibold tracking-[0.12em] text-neutral-500">GUIDE</div>
          <div className="mt-1 text-sm font-semibold text-neutral-900">経営戦略を実現する流れ</div>
          <div className="mt-3 space-y-3">
            {stageGuide.map((item) => (
              <div
                key={item.stage}
                className="border-t border-neutral-200/80 pt-3 first:border-t-0 first:pt-0"
              >
                <div className="flex items-center gap-2 text-[12px] font-semibold text-neutral-700">
                  <Link
                    href={item.href}
                    className="underline-offset-4 hover:text-bluegray-deep hover:underline focus:outline-none focus-visible:underline"
                  >
                    {item.stage}｜{item.title}
                  </Link>
                  <span className="shrink-0 rounded-full border border-bluegray-light bg-white px-2 py-0.5 text-[10px] font-semibold text-bluegray-deep">
                    {item.layer}層
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-neutral-600 flex-wrap">
                  {item.subtitle && (
                    <span className="font-normal text-neutral-700">{item.subtitle}</span>
                  )}
                  {item.subtitle && item.owner && (
                    <span className="text-neutral-400">｜</span>
                  )}
                  {item.owner && (
                    <span className="font-normal text-neutral-600">{item.owner}</span>
                  )}
                </div>
                <div className="mt-1.5 text-[11px] leading-5 text-neutral-600">{item.description}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-4 space-y-3 xl:hidden">
        {stageLinks.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="flex items-center justify-between rounded-2xl border border-neutral-300 bg-white px-5 py-3 shadow-sm transition-colors hover:bg-neutral-100"
          >
            <span className="text-base font-semibold text-neutral-900">{item.label}</span>
            <span className="text-neutral-400">→</span>
          </Link>
        ))}

        <div className="rounded-2xl border border-neutral-200 bg-neutral-50/70 p-4">
          <div className="text-[12px] font-semibold tracking-[0.12em] text-neutral-500">GUIDE</div>
          <div className="mt-1 text-sm font-semibold text-neutral-900">経営戦略を実現する流れ</div>
          <div className="mt-3 space-y-3">
            {stageGuide.map((item) => (
              <div key={item.stage} className="border-t border-neutral-200/80 pt-3 first:border-t-0 first:pt-0">
                <div className="flex items-center gap-2 text-[12px] font-semibold text-neutral-700">
                  <Link
                    href={item.href}
                    className="underline-offset-4 hover:text-bluegray-deep hover:underline focus:outline-none focus-visible:underline"
                  >
                    {item.stage}｜{item.title}
                  </Link>
                  <span className="shrink-0 rounded-full border border-bluegray-light bg-white px-2 py-0.5 text-[10px] font-semibold text-bluegray-deep">
                    {item.layer}層
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-neutral-600 flex-wrap">
                  {item.subtitle && (
                    <span className="font-normal text-neutral-700">{item.subtitle}</span>
                  )}
                  {item.subtitle && item.owner && (
                    <span className="text-neutral-400">｜</span>
                  )}
                  {item.owner && (
                    <span className="font-normal text-neutral-600">{item.owner}</span>
                  )}
                </div>
                <div className="mt-1.5 text-[11px] leading-5 text-neutral-600">{item.description}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
