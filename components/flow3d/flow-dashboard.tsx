'use client';

import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Box, CalendarDays, ChevronDown, Network } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { FLOW3D_CMS, type Flow3dAlert, type Flow3dCm, type Flow3dCmFlow, type Flow3dNode, type Flow3dPayload } from '@/types/flow3d';
import FlowDiagram from './flow-diagram';
import { shipmentValue } from './flow-board-data';
import { captureTime, count, money, priceMonthLabel, weekChange } from './flow-format';

const FlowScene = dynamic(() => import('./flow-scene'), {
  ssr: false,
  loading: () => <p role="status" className="grid min-h-72 place-items-center text-sm">공장 조감도를 불러오는 중입니다.</p>,
});

const tabs = [
  { key: 'plantMap', label: '공장 적치·출고 맵' },
  { key: 'cmFlow', label: 'CM 흐름·결품 관제' },
] as const;
type TabKey = typeof tabs[number]['key'];
type View = Flow3dPayload[TabKey];

const card = 'rounded-xl border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900';
const secondary = 'text-slate-700 dark:text-slate-300';
const action = 'rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-semibold hover:border-blue-500 dark:border-slate-600 dark:bg-slate-900';

function flowHref(week: string, cm: Flow3dCm, view: TabKey) {
  return `/flow-3d?${new URLSearchParams({ week, cm, view })}`;
}

function createMediaQuery(query: string) {
  return {
    subscribe(callback: () => void) {
      const media = window.matchMedia(query);
      media.addEventListener('change', callback);
      return () => media.removeEventListener('change', callback);
    },
    getSnapshot: () => window.matchMedia(query).matches,
  };
}
const darkQuery = createMediaQuery('(prefers-color-scheme: dark)');
const mobileQuery = createMediaQuery('(max-width: 767px)');
const reducedQuery = createMediaQuery('(prefers-reduced-motion: reduce)');
const serverMedia = () => false;

function displayCount(value: number | null, unit: string) {
  return value == null ? '확인 불가' : `${count.format(value)}${unit}`;
}

function Totals({ view }: { view: View }) {
  const metrics = [
    { label: '제품 재고', value: money(view.totals.productStockValue) },
    { label: '자재 재고', value: money(view.totals.materialStockValue) },
    { label: '주간 출고', value: money(view.totals.shippedValue) },
    ...(view.view === 'PLANT_MAP' ? [
      { label: '주간 생산', value: money(view.totals.producedValue) },
    ] : [
      {
        label: '완제품 미납', value: displayCount(view.totals.backorderCount, '품목'),
        alert: (view.totals.backorderCount ?? 0) > 0,
        note: `주문행 ${displayCount(view.totals.backorderLineCount, '건')} (/delivery 기준)`,
      },
      { label: '자재 부족', value: displayCount(view.totals.shortageCount, '건'), alert: (view.totals.shortageCount ?? 0) > 0 },
    ]),
  ];
  return (
    <dl className={`grid grid-cols-2 gap-2 ${view.view === 'PLANT_MAP' ? 'sm:grid-cols-4' : 'sm:grid-cols-5'}`}>
      {metrics.map(({ label, value, alert, note }) => (
        <div key={label} className={`${card} px-3 py-2.5`}>
          <dt className={`text-[13px] font-semibold ${secondary}`}>{label}</dt>
          <dd className={`mt-0.5 text-xl font-bold tabular-nums lg:text-2xl ${alert ? 'text-red-800 dark:text-red-300' : ''}`}>{value}</dd>
          {note && <dd className={`mt-0.5 text-[13px] ${secondary}`}>{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

const health = { NORMAL: '정상', SLOW: '소진 지연', RISK: '위험', UNKNOWN: '판정 정보 없음' };

function NodeDetail({ view, node }: { view: View; node: Flow3dNode | undefined }) {
  if (!node) return <p className={`p-4 text-sm ${secondary}`}>상세를 볼 노드를 선택하세요.</p>;
  if (node.kind === 'SHIPMENT') {
    const amount = shipmentValue(view, node.id);
    return <div className="p-4"><h2 className="text-base font-bold">{node.label}</h2><p className="mt-2 text-sm">주간 출고 <strong className="ml-1 text-xl tabular-nums">{money(amount)}</strong></p></div>;
  }
  const items = node.topItems.toSorted((a, b) => b.value - a.value).slice(0, 10);
  return (
    <>
      <div className="border-b border-slate-300 p-3 dark:border-slate-700">
        <h2 className="text-base font-bold">{node.label}</h2>
        <p className="mt-1 text-xl font-bold tabular-nums">{money(node.stockValue)}</p>
        <p className={`text-[13px] font-medium ${secondary}`}>{weekChange(node)} · {health[node.health]}</p>
        {node.unpricedItemCount > 0 && <p className="text-[13px] text-amber-800 dark:text-amber-200">단가없음 {count.format(node.unpricedItemCount)}품목</p>}
        {node.healthReason && <p className={`mt-1 text-[13px] ${secondary}`}>{node.healthReason}</p>}
      </div>
      <div className="p-3">
        <h3 className="text-sm font-bold">재고금액 상위 {items.length || 10}품목</h3>
        {items.length ? (
          <ul className="mt-1 grid max-h-80 divide-y divide-slate-200 overflow-y-auto pr-1 dark:divide-slate-700">
            {items.map((item, index) => {
              const price = priceMonthLabel(item.priceMonth, view.latestPriceMonth);
              return (
                <li key={`${item.code}:${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 py-2 text-[13px]">
                  <p className="font-semibold break-keep">{item.name}</p>
                  <span className="text-right font-bold tabular-nums">{money(item.value)}</span>
                  <p className={secondary}><span className="font-mono">{item.code}</span> · {count.format(item.qty)} {item.unit}</p>
                  <p className={`text-right ${price.startsWith('과거월') ? 'font-bold text-amber-800 dark:text-amber-200' : secondary}`}>{price}</p>
                  {item.coverageDays !== null && <p className={`col-span-2 ${secondary}`}>재고 {count.format(item.coverageDays)}일분</p>}
                </li>
              );
            })}
          </ul>
        ) : <p className={`py-3 text-[13px] ${secondary}`}>표시할 재고 품목이 없습니다.</p>}
      </div>
    </>
  );
}

function AlertList({ view, selectedId, onSelect }: { view: Flow3dCmFlow; selectedId?: string; onSelect: (id: string) => void }) {
  const [kind, setKind] = useState<Flow3dAlert['kind']>('BACKORDER');
  const alerts = view.alerts.filter((alert) => alert.kind === kind).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const backorders = view.totals.backorderCount;
  const shortage = view.totals.shortageCount;
  const total = kind === 'BACKORDER' ? backorders : shortage;
  return (
    <section className={card}>
      <div className="border-b border-slate-300 px-3 py-3 dark:border-slate-700">
        <h2 className="flex items-center gap-2 text-base font-bold"><AlertTriangle size={17} className="text-amber-700 dark:text-amber-300" aria-hidden="true" />결품 경고</h2>
        <p className={`mt-1 text-[13px] font-semibold ${secondary}`}>미납 {displayCount(backorders, '품목')} · 자재 부족 {displayCount(shortage, '건')}</p>
        <p className={`text-[13px] ${secondary}`}>금액 상위 {count.format(view.alerts.length)}건 표시</p>
      </div>
      <div role="group" aria-label="결품 경고 유형" className="grid grid-cols-2 gap-1 border-b border-slate-300 p-1.5 dark:border-slate-700">
        {([{ kind: 'BACKORDER', name: '미납' }, { kind: 'MATERIAL_SHORTAGE', name: '자재 부족' }] as const).map((entry) => (
          <button type="button" key={entry.kind} aria-pressed={kind === entry.kind} onClick={() => setKind(entry.kind)} className={`rounded-md px-1 py-1.5 text-[13px] font-bold ${kind === entry.kind ? 'bg-blue-700 text-white' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}>{entry.name}</button>
        ))}
      </div>
      {alerts.length ? (
        <ul className="max-h-96 divide-y divide-slate-200 overflow-y-auto dark:divide-slate-700">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <button type="button" onClick={() => onSelect(alert.nodeId)} className={`w-full px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 ${selectedId === alert.nodeId ? 'bg-blue-50/70 dark:bg-blue-950/40' : ''}`}>
                <span className="flex flex-wrap items-center justify-between gap-x-2 text-[13px]">
                  <span className={`font-bold ${alert.severity === 'HIGH' ? 'text-red-800 dark:text-red-300' : 'text-amber-800 dark:text-amber-200'}`}>{alert.severity === 'HIGH' ? '높음' : '중간'}</span>
                  <span className={`font-mono ${secondary}`}>{alert.code}</span>
                </span>
                <span className="block text-[13px] font-semibold break-keep">{alert.name}</span>
                <span className="block text-[13px] font-bold tabular-nums">{count.format(alert.qty)} {alert.unit}{alert.value !== null && ` · ${money(alert.value)}`}</span>
                <span className={`block text-[13px] leading-snug ${secondary}`}>{alert.reason}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className={`p-3 text-[13px] ${secondary}`}>{total == null ? '이 유형의 경고를 확인할 수 없습니다.' : '표시할 경고가 없습니다.'}</p>}
    </section>
  );
}

function LoadingPanel({ cm, failed, onRetry }: { cm: Flow3dCm; failed: boolean; onRetry: () => void }) {
  if (failed) return <div role="alert" className={`${card} flex flex-wrap items-center gap-3 p-4 text-sm`}><span>{cm} 집계를 불러오지 못했습니다.</span><button type="button" onClick={onRetry} className={action}>다시 시도</button></div>;
  return (
    <div role="status" className="space-y-3">
      <p className={`text-sm font-semibold ${secondary}`}>{cm} 집계 중 — 첫 조회는 20초 안팎 걸릴 수 있습니다</p>
      <div className="grid grid-cols-2 gap-2 motion-safe:animate-pulse sm:grid-cols-5" aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => <div key={index} className={`${card} h-19 p-3`}><div className="h-3 w-20 rounded bg-slate-200 dark:bg-slate-700" /><div className="mt-3 h-5 w-24 rounded bg-slate-200 dark:bg-slate-700" /></div>)}
      </div>
      <div className={`${card} grid min-h-64 grid-cols-3 items-center gap-4 p-4 motion-safe:animate-pulse`} aria-hidden="true">
        {[0, 1, 2].map((column) => <div key={column} className="h-14 rounded-lg bg-slate-200 dark:bg-slate-700" />)}
      </div>
    </div>
  );
}

function Criteria({ view }: { view: View }) {
  return (
    <details className={`group ${card} px-3 py-2.5 text-sm`}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-bold"><ChevronDown size={15} aria-hidden="true" className="group-open:rotate-180" />집계·판정 기준</summary>
      <dl className="mt-2 space-y-2 border-t border-slate-200 pt-2 dark:border-slate-700">
        {view.criteria.items.map(({ label, text }, index) => (
          <div key={`${label}:${index}`}><dt className="font-bold">{label}</dt><dd className={`whitespace-pre-wrap ${secondary}`}>{text}</dd></div>
        ))}
      </dl>
    </details>
  );
}

export default function FlowDashboard({ initialData, isMock = false, loadCmFlowAction }: {
  initialData: Flow3dPayload;
  isMock?: boolean;
  loadCmFlowAction: (weekEnd: string, cm: Flow3dCm) => Promise<Flow3dCmFlow>;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const tab = params.get('view') === 'cmFlow' ? 'cmFlow' : 'plantMap';
  const requestedCm = FLOW3D_CMS.find((option) => option === params.get('cm')) ?? 'CM1';
  const weekEnd = initialData.plantMap.weekEnd;
  const cmKey = `${weekEnd}:${requestedCm}`;
  const requests = useRef(new Map<string, Promise<Flow3dCmFlow>>());
  const prefetched = useRef(new Set<string>());
  const hoverTimer = useRef<number>(undefined);
  const [cmByWeek, setCmByWeek] = useState<Record<string, Flow3dCmFlow>>({});
  const [failedCm, setFailedCm] = useState<{ key: string; attempt: number }>();
  const [attempt, setAttempt] = useState(0);
  const [sceneEnabled, setSceneEnabled] = useState(false);
  const [sceneUnavailable, setSceneUnavailable] = useState(false);
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();
  const dark = useSyncExternalStore(darkQuery.subscribe, darkQuery.getSnapshot, serverMedia);
  const mobile = useSyncExternalStore(mobileQuery.subscribe, mobileQuery.getSnapshot, serverMedia);
  const reducedMotion = useSyncExternalStore(reducedQuery.subscribe, reducedQuery.getSnapshot, serverMedia);
  const detail = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<TabKey, HTMLButtonElement>>>({});

  const plantMap = tab === 'plantMap';
  const cmFlow = initialData.cmFlow.cm === requestedCm ? initialData.cmFlow : cmByWeek[cmKey];
  const view = plantMap ? initialData.plantMap : cmFlow;
  const waitingForCm = !plantMap && !cmFlow;
  const cmLoadFailed = waitingForCm && failedCm?.key === cmKey && failedCm.attempt === attempt;
  const showScene = plantMap && sceneEnabled && !mobile && !sceneUnavailable;
  const selectionKey = plantMap ? 'plantMap' : requestedCm;
  const selected = view?.nodes.find((node) => node.id === selections[selectionKey])
    ?? view?.nodes.find((node) => node.kind === (plantMap ? 'PLANT' : 'PRODUCT_STAGE')) ?? view?.nodes[0];

  const requestCm = useCallback((cm: Flow3dCm) => {
    const key = `${weekEnd}:${cm}`;
    const existing = requests.current.get(key);
    if (existing) return existing;
    const request = loadCmFlowAction(weekEnd, cm).then((data) => {
      if (data.cm !== cm || data.weekEnd !== weekEnd) throw new Error('선택한 주차 또는 CM과 다른 응답입니다.');
      return data;
    }).catch((error) => {
      requests.current.delete(key);
      throw error;
    });
    requests.current.set(key, request);
    return request;
  }, [loadCmFlowAction, weekEnd]);

  useEffect(() => {
    if (!waitingForCm) return;
    let active = true;
    void requestCm(requestedCm).then((data) => {
      if (active) setCmByWeek((previous) => ({ ...previous, [cmKey]: data }));
    }).catch(() => {
      if (active) setFailedCm({ key: cmKey, attempt });
    });
    return () => { active = false; };
  }, [attempt, cmKey, requestCm, requestedCm, waitingForCm]);

  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  function queuePrefetch(cm: Flow3dCm) {
    window.clearTimeout(hoverTimer.current);
    if (pending || requestedCm === cm || initialData.cmFlow.cm === cm) return;
    const key = `${weekEnd}:${cm}`;
    if (prefetched.current.has(key)) return;
    hoverTimer.current = window.setTimeout(() => {
      prefetched.current.add(key);
      void requestCm(cm).catch(() => {});
    }, 170);
  }

  function selectTab(next: TabKey) {
    if (tab !== next) window.history.pushState(null, '', flowHref(weekEnd, requestedCm, next));
  }

  const onUnavailable = useCallback(() => setSceneUnavailable(true), []);
  const onSelect = useCallback((id: string) => {
    setSelections((previous) => ({ ...previous, [selectionKey]: id }));
    const panel = detail.current;
    if (panel && (plantMap || mobile)) panel.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' });
  }, [mobile, plantMap, reducedMotion, selectionKey]);

  return (
    <div className="min-w-0 space-y-3 pb-4 text-slate-950 lg:p-3 dark:bg-slate-950 dark:text-slate-50">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h1 className="flex items-center gap-2 text-xl font-bold"><Network size={19} aria-hidden="true" />재고 흐름 3D</h1>
            {isMock && <span className="rounded bg-slate-100 px-1.5 text-xs font-medium dark:bg-slate-800">목업 데이터</span>}
            {view && <span className={`text-[13px] ${secondary}`}>{captureTime(view.capturedAt)}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className={`flex items-center gap-1.5 ${action}`}>
              <CalendarDays size={15} aria-hidden="true" /><span className="sr-only">기준 주차</span>
              <select value={weekEnd} disabled={pending} onChange={(event) => {
                const nextWeek = event.target.value;
                startTransition(() => router.push(flowHref(nextWeek, requestedCm, tab), { scroll: false }));
              }} className="bg-transparent tabular-nums dark:[color-scheme:dark]">
                {initialData.weeks.map((week) => <option key={week} value={week}>{week} 주차</option>)}
              </select>
            </label>
            {plantMap && (
              <>
                <button type="button" aria-pressed={showScene} disabled={mobile || sceneUnavailable} onClick={() => setSceneEnabled((active) => !active)} className={`flex items-center gap-1.5 ${action} disabled:opacity-65 ${showScene ? 'border-blue-500 text-blue-800 dark:text-blue-200' : ''}`}>
                  <Box size={15} aria-hidden="true" />공장 조감도
                </button>
                {mobile && <span className={`text-[13px] ${secondary}`}>데스크톱에서 보기</span>}
              </>
            )}
          </div>
        </div>
        <p className={`text-[13px] ${secondary}`}>이 화면은 상단 플랜트·기간·BOX 필터를 쓰지 않습니다 — 주차 선택만 적용</p>
      </header>

      <div role="tablist" aria-label="재고 흐름 보기" className="flex gap-2 border-b border-slate-300 dark:border-slate-700">
        {tabs.map(({ key, label }) => (
          <button key={key} ref={(element) => { if (element) tabRefs.current[key] = element; }} type="button" role="tab" id={`flow-tab-${key}`}
            disabled={pending} aria-selected={tab === key} aria-controls="flow-panel" tabIndex={tab === key ? 0 : -1}
            onClick={() => selectTab(key)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'plantMap' : event.key === 'End' ? 'cmFlow' : key === 'plantMap' ? 'cmFlow' : 'plantMap';
              selectTab(next);
              tabRefs.current[next]?.focus();
            }}
            className={`-mb-px border-b-2 px-2 py-2 text-[13px] font-bold sm:px-3 sm:text-sm ${tab === key ? 'border-blue-600 text-blue-800 dark:border-blue-300 dark:text-blue-200' : `border-transparent ${secondary}`}`}>{label}</button>
        ))}
      </div>

      <div id="flow-panel" role="tabpanel" aria-labelledby={`flow-tab-${tab}`} className="space-y-3">
        {!plantMap && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">{[requestedCm, cmFlow?.categories.join('·'), cmFlow?.plants.join('·')].filter(Boolean).join(' · ')}</h2>
            <div role="group" aria-label="CM 선택" className={`inline-flex overflow-hidden ${card}`}>
              {FLOW3D_CMS.map((cm) => (
                <button type="button" key={cm} disabled={pending} aria-pressed={requestedCm === cm}
                  onPointerEnter={(event) => { if (event.pointerType === 'mouse') queuePrefetch(cm); }}
                  onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
                  onClick={() => { if (cm !== requestedCm) window.history.pushState(null, '', flowHref(weekEnd, cm, 'cmFlow')); }}
                  className={`px-3 py-1.5 text-[13px] font-bold ${requestedCm === cm ? 'bg-blue-700 text-white' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}>{cm}</button>
              ))}
            </div>
          </div>
        )}
        {waitingForCm || !view ? <LoadingPanel cm={requestedCm} failed={cmLoadFailed} onRetry={() => setAttempt((previous) => previous + 1)} /> : (
          <>
            <Totals view={view} />
            {plantMap && sceneUnavailable && <p role="status" className={`text-[13px] ${secondary}`}>WebGL을 사용할 수 없어 2D 흐름판으로 표시합니다.</p>}
            <div className={`grid min-w-0 items-start gap-3 ${plantMap ? '' : '2xl:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_285px]'}`}>
              {showScene && view.view === 'PLANT_MAP' ? (
                <FlowScene view={view} dark={dark} reducedMotion={reducedMotion} selectedId={selected?.id} onSelect={onSelect} onUnavailable={onUnavailable} />
              ) : <FlowDiagram view={view} selectedId={selected?.id} onSelect={onSelect} dark={dark} />}
              <aside aria-label="경고 및 선택 노드 상세" className="min-w-0 space-y-3">
                {view.view === 'CM_FLOW' && <AlertList key={view.cm} view={view} selectedId={selected?.id} onSelect={onSelect} />}
                <section ref={detail} className={`${card} scroll-mt-20`} aria-label="선택 노드 상세"><NodeDetail view={view} node={selected} /></section>
              </aside>
            </div>
            <Criteria view={view} />
          </>
        )}
      </div>
    </div>
  );
}
