'use client';

import { Fragment, useLayoutEffect, useMemo, useRef } from 'react';
import { MoveDown } from 'lucide-react';
import type { Flow3dCmFlow, Flow3dPlantMap } from '@/types/flow3d';
import { boardScales, cmColumns, cmLane, flowStyle, mapColumns, plantLanes, type Band, type BoardNode, type Lane } from './flow-board-data';
import { count, flowMoney, money, weekChange } from './flow-format';
import styles from './flow-board.module.css';

export function SeverityBadge({ alerts }: { alerts: BoardNode['alerts'] }) {
  if (!alerts.high && !alerts.medium) return null;
  return (
    <span title="목록에 표시되는 경고 기준" className="inline-flex w-fit flex-wrap items-center gap-x-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-950 dark:bg-amber-950 dark:text-amber-200">
      <span className="sr-only">표시 경고</span>
      <span>높음 {count.format(alerts.high)}</span><span aria-hidden="true">·</span><span>중간 {count.format(alerts.medium)}</span>
    </span>
  );
}

const healthClass = {
  NORMAL: 'bg-sky-600 dark:bg-sky-400',
  SLOW: 'bg-amber-600 dark:bg-amber-400',
  RISK: 'bg-red-600 dark:bg-red-400',
  UNKNOWN: 'bg-slate-500 dark:bg-slate-400',
};

function NodeCard({ item, selected, onSelect, pipeline, maximum }: {
  item: BoardNode; selected: boolean; onSelect: (id: string) => void; pipeline: boolean; maximum: number;
}) {
  const { node, value, title, alerts } = item;
  const ship = node.kind === 'SHIPMENT';
  const ratio = Math.max(0, value / maximum);
  // 공장 맵은 높이에, CM 흐름은 면적에 금액을 대응시킨다.
  const height = Math.max(7, pipeline ? Math.sqrt(ratio) * 46 : ratio * 70);
  const tone = ship ? 'bg-orange-600 dark:bg-orange-400' : healthClass[node.health];
  return (
    <button
      type="button"
      data-flow-node={node.id}
      onClick={() => onSelect(node.id)}
      aria-pressed={selected}
      className={`flex min-h-15 w-full min-w-0 items-center gap-2 rounded-lg border px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
        selected ? 'border-blue-600 bg-blue-50 dark:border-blue-400 dark:bg-blue-950'
          : 'border-slate-300 bg-white hover:border-blue-500 dark:border-slate-600 dark:bg-slate-900 dark:hover:border-blue-400'
      }`}
    >
      <span className={`flex shrink-0 justify-center ${pipeline ? 'w-12' : 'w-3'}`} aria-hidden="true">
        <span className={`block rounded-sm ${tone}`} style={{ height, width: pipeline ? height : 8 }} />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="text-[13px] leading-tight font-semibold break-keep text-slate-800 dark:text-slate-200">{title}</span>
        <span className="text-[15px] leading-tight font-bold tabular-nums text-slate-950 dark:text-white">{ship && value === 0 ? '출고 없음' : money(value)}</span>
        {!ship && <span className="text-[13px] leading-tight break-keep text-slate-700 dark:text-slate-300">{weekChange(node)}</span>}
        {node.unpricedItemCount > 0 && <span className="text-[13px] leading-tight text-amber-800 dark:text-amber-200">단가없음 {count.format(node.unpricedItemCount)}품목</span>}
        {pipeline && <SeverityBadge alerts={alerts} />}
      </span>
    </button>
  );
}

function BandColumn({ bands, titles, maximum }: { bands: Band[]; titles: Map<string, string>; maximum: number }) {
  return (
    <div className={styles.connections}>
      {bands.map(({ from, to, value, kind }) => (
        <div
          key={`${from}:${to}`}
          data-flow-band={`${from}\t${to}`}
          className="flex min-w-0 items-center gap-2 rounded-md border border-slate-300 bg-white px-1 py-0.5 text-[13px] leading-tight text-slate-950 dark:border-slate-600 dark:bg-slate-950 dark:text-white"
        >
          <span className={styles.mobileRoute}>
            <span className="flex items-center gap-1 text-slate-700 dark:text-slate-300"><MoveDown size={13} aria-hidden="true" />{titles.get(from)} → {titles.get(to)}</span>
            <span className="mt-1 block max-w-20 rounded-sm" style={{ height: 3, width: `${Math.max(3, value / maximum * 100)}%`, background: flowStyle[kind].color }} />
          </span>
          <span className="whitespace-nowrap font-bold tabular-nums" title={`${flowStyle[kind].label} · ${titles.get(from)} → ${titles.get(to)}`}>{flowMoney(value)}</span>
        </div>
      ))}
    </div>
  );
}

function paintLane(canvas: HTMLCanvasElement, root: HTMLElement, bands: Band[], maximum: number, dark: boolean) {
  const ctx = canvas.getContext('2d');
  const bounds = root.getBoundingClientRect();
  if (!ctx || !canvas.offsetWidth || !bounds.height) return;
  const dpr = Math.min(devicePixelRatio || 1, 1.65);
  canvas.width = Math.round(bounds.width * dpr);
  canvas.height = Math.round(bounds.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const nodes = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-flow-node]'), (el) => [el.dataset.flowNode, el.getBoundingClientRect()]));
  const labels = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-flow-band]'), (el) => [el.dataset.flowBand, el.getBoundingClientRect()]));
  const byIn = new Map<string, Band[]>();
  const byOut = new Map<string, Band[]>();
  for (const band of bands) {
    byIn.set(band.to, [...(byIn.get(band.to) ?? []), band]);
    byOut.set(band.from, [...(byOut.get(band.from) ?? []), band]);
  }
  for (const band of bands) {
    const source = nodes.get(band.from);
    const target = nodes.get(band.to);
    const label = labels.get(`${band.from}\t${band.to}`);
    if (!source || !target || !label) continue;
    const x1 = source.right - bounds.left;
    const x2 = target.left - bounds.left;
    const xm = (label.left + label.right) / 2 - bounds.left;
    const ym = (label.top + label.bottom) / 2 - bounds.top;
    const start = byOut.get(band.from)!;
    const end = byIn.get(band.to)!;
    const y1 = source.top - bounds.top + source.height * (start.indexOf(band) + 1) / (start.length + 1);
    const y2 = target.top - bounds.top + target.height * (end.indexOf(band) + 1) / (end.length + 1);
    const half = band.value / maximum * 20;
    const a = (x1 + xm) / 2;
    const b = (xm + x2) / 2;
    ctx.fillStyle = flowStyle[band.kind].color;
    ctx.globalAlpha = dark ? 0.75 : 0.66;
    ctx.beginPath();
    ctx.moveTo(x1, y1 - half);
    ctx.bezierCurveTo(a, y1 - half, a, ym - half, xm, ym - half);
    ctx.bezierCurveTo(b, ym - half, b, y2 - half, x2, y2 - half);
    ctx.lineTo(x2, y2 + half);
    ctx.bezierCurveTo(b, y2 + half, b, ym + half, xm, ym + half);
    ctx.bezierCurveTo(a, ym + half, a, y1 + half, x1, y1 + half);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function BoardLane({ lane, nodeMaximum, bandMaximum, dark, pipeline, selectedId, onSelect }: {
  lane: Lane; nodeMaximum: number; bandMaximum: number; dark: boolean; pipeline: boolean; selectedId?: string; onSelect: (id: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bands = useMemo(() => lane.bands.flat(), [lane]);
  const titles = new Map(lane.columns.flatMap(({ nodes }) => nodes.map(({ node, title }) => [node.id, title])));
  useLayoutEffect(() => {
    const element = root.current;
    const layer = canvas.current;
    if (!element || !layer) return;
    const draw = () => paintLane(layer, element, bands, bandMaximum, dark);
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    return () => observer.disconnect();
  }, [bandMaximum, bands, dark]);
  return (
    <section aria-label={lane.title ? `${lane.title} 재고 흐름` : 'CM 재고 흐름'}>
      {lane.title && <h3 className="mb-2 text-sm font-bold text-slate-950 dark:text-white">{lane.title}</h3>}
      <div ref={root} data-type={pipeline ? 'cm' : 'plant'} className={`relative ${styles.lane}`}>
        <canvas ref={canvas} aria-hidden="true" className={`pointer-events-none absolute inset-0 h-full w-full ${styles.canvas}`} />
        {lane.columns.map((column, index) => (
          <Fragment key={column.title}>
            {index > 0 && <BandColumn bands={lane.bands[index - 1]} titles={titles} maximum={bandMaximum} />}
            <div className={styles.column}>
              <p className={`text-[13px] font-semibold text-slate-700 dark:text-slate-300 ${styles.mobileHeading}`}>{column.title}</p>
              {column.nodes.length ? column.nodes.map((item) => (
                <NodeCard key={item.node.id} item={item} selected={item.node.id === selectedId} onSelect={onSelect} pipeline={pipeline} maximum={nodeMaximum} />
              )) : <p className="rounded-lg border border-dashed border-slate-400 p-2 text-[13px] text-slate-700 dark:text-slate-300">표시할 {column.title} 없음</p>}
            </div>
          </Fragment>
        ))}
      </div>
    </section>
  );
}

export default function FlowDiagram({ view, selectedId, onSelect, dark }: {
  view: Flow3dPlantMap | Flow3dCmFlow; selectedId?: string; onSelect: (id: string) => void; dark: boolean;
}) {
  const pipeline = view.view === 'CM_FLOW';
  const lanes = useMemo(() => view.view === 'CM_FLOW' ? [cmLane(view)] : plantLanes(view), [view]);
  const { nodeMaximum, bandMaximum } = boardScales(lanes);
  const labels = pipeline ? cmColumns : mapColumns;
  return (
    <div className={`min-w-0 rounded-xl border border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-900/60 ${styles.board}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-300 px-3 py-3 dark:border-slate-700">
        <h2 className="text-base font-bold">{pipeline ? '단계별 재고 흐름' : '공장별 적치·출고 흐름'}</h2>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-slate-700 dark:text-slate-300">
          {Object.entries(flowStyle).filter(([kind]) => !pipeline || kind !== 'storage').map(([kind, style]) => (
            <span key={kind} className="inline-flex items-center gap-1.5"><span className="h-1.5 w-3 rounded-sm" style={{ background: style.color }} aria-hidden="true" />{style.label}</span>
          ))}
        </div>
      </div>
      <div className="px-3 py-3">
        <div data-type={pipeline ? 'cm' : 'plant'} className={`mb-2 text-[13px] font-bold text-slate-700 dark:text-slate-300 ${styles.columns}`}>
          {labels.map((label, index) => <span key={label} style={{ gridColumn: index * 2 + 1 }}>{label}</span>)}
        </div>
        <div className="divide-y divide-slate-300 [&>section+section]:pt-3 [&>section:not(:last-child)]:pb-3 dark:divide-slate-700">
          {lanes.map((lane) => <BoardLane key={lane.key} lane={lane} nodeMaximum={nodeMaximum} bandMaximum={bandMaximum} dark={dark} pipeline={pipeline} selectedId={selectedId} onSelect={onSelect} />)}
        </div>
        {lanes.length === 0 && <p className="py-8 text-center text-[13px]">이 주차에 표시할 재고 흐름이 없습니다.</p>}
        {pipeline && <p className="mt-3 border-t border-slate-300 pt-2 text-[13px] text-slate-700 dark:border-slate-700 dark:text-slate-300">반제품·자사소재: 금액 원천 없음(/materials 는 1~3 대역만)</p>}
      </div>
    </div>
  );
}
