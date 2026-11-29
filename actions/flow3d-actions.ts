'use server';

/**
 * 재고 흐름 3D 탭(`/flow-3d`) 데이터 — 실행·캐시만 한다.
 *
 * 계산은 전부 `lib/flow3d/*` 순수 함수, 조회는 `lib/flow3d/loaders.ts`(클라이언트 주입형)에 있다 —
 * `scripts/verify-flow3d.mjs` 가 **같은 로더·같은 빌더**로 실데이터를 돌려 검증한다.
 * 원천은 기존 화면의 것을 재사용한다 —
 *  - 완제품: `snop_weekly_inventory_snapshots`(/weekly 와 같은 스냅샷)
 *  - 자재: 부족 판정용 자재 사실(`buildFlow3dMaterialQuery`, /materials 와 같은 식 · 재고 0 자재까지 포함),
 *          `getMaterialRequirements`(/materials BOM 소요 — 참고값), `snop_bom_leaf`(BOM 마트), `getProductUsage`
 *  - 미납·ADS: `getDashboardData`(/delivery 기본 구간 = 이번 달 1일 ~ 오늘) + 생산투입만 있는 SKU 보충
 *  - 단가 최신월: 스냅샷 price_month 최댓값, 없으면 원가팀 `getEndingInventoryPrices().asOfMonth`
 */

import { unstable_cache } from 'next/cache';
import { gunzipSync, gzipSync } from 'zlib';
import bigqueryClient from '@/lib/bigquery';
import { createAdminSupabaseClient } from '@/lib/admin-auth';
import { getEndingInventoryPrices } from '@/lib/ending-inventory-price';
import { getDashboardData } from '@/actions/dashboard-actions';
import { getMaterialRequirements, getProductUsage } from '@/actions/material-actions';
import { isConsecutiveWeek, seoulToday, weekRangeOf } from '@/lib/weekly/week';
import {
  assertWeekLoaded,
  flow3dDateWindow,
  FLOW3D_USAGE_MONTHS,
  latestPriceMonthOf,
  parseFlow3dWeekParam,
  supplementUsageOnlySignals,
  toProductSignals,
  type Flow3dProductSignal,
} from '@/lib/flow3d/common';
import {
  loadFlow3dBomLeaves,
  loadFlow3dCapturedAt,
  loadFlow3dCmMapping,
  loadFlow3dFgDispoPairs,
  loadFlow3dMaterialFacts,
  loadFlow3dProductConsumption,
  loadFlow3dSnapshotRows,
  loadFlow3dWeeks,
  type Flow3dQueryFn,
} from '@/lib/flow3d/loaders';
import { buildPlantMap, type Flow3dWeekInput } from '@/lib/flow3d/plant-map';
import { allocateCmMaterials, buildCmFlow, cmRootsOf, normalizeFlow3dCm } from '@/lib/flow3d/cm-flow';
import type { IntegratedItem } from '@/types/analysis';
import type { Flow3dCm, Flow3dCmFlow, Flow3dPayload, Flow3dPlantMap } from '@/types/flow3d';
import type { Flow3dMaterialFact, ProductConsumptionRow } from '@/lib/flow3d/queries';

/* ------------------------------------------------------------------ */
/* 캐시 규약                                                            */
/*                                                                      */
/* 전부 `report-data` 태그 · revalidate 600 · 큰 것은 gzip+base64(항목당 2MB — verify [7]).  */
/*  - flow3d-v6-week-<요청|latest>     : 주차 해석. 두 뷰가 같은 주차를 보게 하는 단일 지점   */
/*  - flow3d-v6-plant-<주차>           : 뷰 A. CM 과 무관 → CM 을 바꿔도 다시 계산하지 않는다  */
/*  - flow3d-v6-cm-<주차>-<CM>         : 뷰 B                                    */
/*  - flow3d-v6-fg-dispo · -material-facts-<오늘> · -fg-usage-<오늘> : 두 뷰가 공유하는 원천  */
/* 뷰 키의 <주차> 는 'latest' 가 아니라 **해석된 실제 주차**다.                               */
/* ⚠️ 계산 결과가 바뀌는 수정을 하면 버전을 올릴 것.                                        */
/*    v6: 재고 0 자재는 최근 14일 실사용이 있을 때만 부족 판정(사용 중단 추정 제외) · 자재 사실에 14일 실소진 열.     */
/*    v5: 교차 검토 반영(재고 0 자재 부족 판정·ADS 보충·소진일 단가 일치·dispo null 보존·CM 후보 확대·     */
/*        전주만 있는 공장 유지·PK 정렬 페이징·주차 검증·미납 null/주문행 수·latestPriceMonth·RISK=HIGH)      */
/*    v4: 뷰 A·B 캐시 분리. v3: CM 선택. v2: 부족 판정 실소진 기준·상위 30건.                       */
/* ------------------------------------------------------------------ */

const CACHE_VERSION = 'flow3d-v6';
const CACHE_OPTIONS = { revalidate: 600, tags: ['report-data'] };

const pack = (value: unknown) => gzipSync(JSON.stringify(value), { level: 9 }).toString('base64');
const unpack = <T,>(compressed: string) => JSON.parse(gunzipSync(Buffer.from(compressed, 'base64')).toString('utf-8')) as T;

const runQuery: Flow3dQueryFn = async (query, params, types) => {
  const [rows] = await bigqueryClient.query({ query, params, types: types as Record<string, string> | undefined });
  return rows as Record<string, unknown>[];
};

interface Flow3dWeekContext {
  weeks: string[];
  targetWeek: string;
  priorWeek: string | null;
  comparable: boolean;
}

/** 기본 = 최신 **마감** 주차. 주어진 주차가 적재 목록에 없으면 「없는 주차입니다」 */
async function resolveWeekUncached(requestedWeek: string | null): Promise<Flow3dWeekContext> {
  const weeks = await loadFlow3dWeeks(createAdminSupabaseClient());
  if (weeks.length === 0) throw new Error('아직 적재된 주간 스냅샷이 없습니다. /weekly 적재 후 다시 열어 주세요.');
  if (requestedWeek) assertWeekLoaded(requestedWeek, weeks);
  const currentWeekEnd = weekRangeOf(seoulToday()).weekEnd;
  const closedWeeks = weeks.filter((week) => week < currentWeekEnd);
  const targetWeek = requestedWeek || closedWeeks[0] || weeks[0];
  const priorWeek = weeks.find((week) => week < targetWeek) || null;
  return { weeks, targetWeek, priorWeek, comparable: !!priorWeek && isConsecutiveWeek(priorWeek, targetWeek) };
}

/** 두 뷰가 공유하는 주차 해석 — 형식 검증(형식·실재 날짜·일요일)은 캐시 밖에서 먼저 한다 */
function resolveWeek(requestedWeek: unknown): Promise<Flow3dWeekContext> {
  const requested = parseFlow3dWeekParam(requestedWeek);
  return unstable_cache(() => resolveWeekUncached(requested), [`${CACHE_VERSION}-week-${requested || 'latest'}`], CACHE_OPTIONS)();
}

/* ------------------------------------------------------------------ */
/* 공유 원천 (캐시)                                                      */
/* ------------------------------------------------------------------ */

async function loadFgDispo(): Promise<Map<string, string>> {
  const pairs = await unstable_cache(() => loadFlow3dFgDispoPairs(runQuery), [`${CACHE_VERSION}-fg-dispo`], CACHE_OPTIONS)();
  return new Map(pairs);
}

async function loadMaterialFacts(window: ReturnType<typeof flow3dDateWindow>): Promise<Flow3dMaterialFact[]> {
  const compressed = await unstable_cache(
    async () => pack(await loadFlow3dMaterialFacts(runQuery, window)),
    [`${CACHE_VERSION}-material-facts-${window.today}`],
    CACHE_OPTIONS,
  )();
  return unpack<Flow3dMaterialFact[]>(compressed);
}

async function loadProductConsumption(window: ReturnType<typeof flow3dDateWindow>): Promise<ProductConsumptionRow[]> {
  const compressed = await unstable_cache(
    async () => pack(await loadFlow3dProductConsumption(runQuery, window)),
    [`${CACHE_VERSION}-fg-usage-${window.today}`],
    CACHE_OPTIONS,
  )();
  return unpack<ProductConsumptionRow[]>(compressed);
}

async function loadProductSignals(window: ReturnType<typeof flow3dDateWindow>): Promise<{
  signals: Map<string, Flow3dProductSignal> | null;
  note: string | null;
}> {
  // /delivery 기본 화면과 같은 구간 → 같은 캐시 키를 공유한다
  const result = await getDashboardData(window.monthStartIso, window.todayIso);
  if (!result?.success || !result.data) {
    return { signals: null, note: `미납·ADS 원천(/delivery) 조회 실패: ${result?.message || '알 수 없음'} — 미납 경고와 완제품 소진일을 비웠다` };
  }
  const base = toProductSignals(result.data.integratedArray as IntegratedItem[]);
  const consumption = await loadProductConsumption(window);
  return { signals: supplementUsageOnlySignals(base, consumption, window.today).signals, note: null };
}

async function loadLatestPriceFallback(): Promise<string | null> {
  try {
    const prices = await getEndingInventoryPrices();
    return prices.available ? prices.asOfMonth : null;
  } catch {
    return null;
  }
}

/** 두 뷰 공통 입력 */
async function loadWeekInput(context: Flow3dWeekContext): Promise<Flow3dWeekInput> {
  const { targetWeek, priorWeek, comparable } = context;
  const window = flow3dDateWindow(seoulToday());
  const supabase = createAdminSupabaseClient();

  const [current, previous, cmMapping, capturedAt, fgDispo, product, facts, requirements, priceFallback] = await Promise.all([
    loadFlow3dSnapshotRows(supabase, targetWeek),
    comparable && priorWeek ? loadFlow3dSnapshotRows(supabase, priorWeek) : Promise.resolve([]),
    loadFlow3dCmMapping(supabase),
    loadFlow3dCapturedAt(supabase, targetWeek),
    loadFgDispo(),
    loadProductSignals(window),
    loadMaterialFacts(window),
    getMaterialRequirements(),
    loadLatestPriceFallback(),
  ]);

  return {
    weekEnd: targetWeek,
    capturedAt,
    current,
    previous,
    cmMapping,
    fgDispo,
    productSignals: product.signals,
    materialFacts: facts,
    materialRequirements: requirements,
    usageWindowDays: window.usageWindowDays,
    backorderWindowLabel: `${window.monthStartIso}~${window.todayIso} 납품요청분, 오늘 이후 요청분 제외`,
    notes: product.note ? [product.note] : [],
    latestPriceMonth: latestPriceMonthOf(current, priceFallback),
  };
}

async function buildCmFlowForWeek(context: Flow3dWeekContext, cm: Flow3dCm): Promise<Flow3dCmFlow> {
  const [weekInput, production] = await Promise.all([loadWeekInput(context), getProductUsage(FLOW3D_USAGE_MONTHS)]);
  const supabase = createAdminSupabaseClient();

  // 그 CM 의 완제품 후보 → 그 자재 → 그 자재를 쓰는 모든 완제품(지분 분모). BOM 리프는 PK 복합 정렬 페이징
  const roots = cmRootsOf(weekInput, cm, production.map((row) => row.matnr));
  const cmLeaves = await loadFlow3dBomLeaves(supabase, 'root_matnr', roots);
  const sharedLeaves = await loadFlow3dBomLeaves(supabase, 'material_code', cmLeaves.map((leaf) => leaf.materialCode));
  const rootSet = new Set(roots);
  const allocation = allocateCmMaterials({
    cm,
    leaves: [...cmLeaves, ...sharedLeaves],
    production,
    isCmRoot: (code) => rootSet.has(code),
    facts: weekInput.materialFacts,
  });
  return buildCmFlow({ ...weekInput, allocation });
}

function cachedPlantMap(context: Flow3dWeekContext): Promise<Flow3dPlantMap> {
  return unstable_cache(
    async () => pack(buildPlantMap(await loadWeekInput(context))),
    [`${CACHE_VERSION}-plant-${context.targetWeek}`],
    CACHE_OPTIONS,
  )().then((compressed) => unpack<Flow3dPlantMap>(compressed));
}

function cachedCmFlow(context: Flow3dWeekContext, cm: Flow3dCm): Promise<Flow3dCmFlow> {
  return unstable_cache(
    async () => pack(await buildCmFlowForWeek(context, cm)),
    [`${CACHE_VERSION}-cm-${context.targetWeek}-${cm}`],
    CACHE_OPTIONS,
  )().then((compressed) => unpack<Flow3dCmFlow>(compressed));
}

/* ------------------------------------------------------------------ */
/* 공개 액션                                                            */
/*                                                                      */
/* 인증은 middleware.ts 가 전 경로에서 막는다. 이 저장소의 조회 전용 액션(weekly·material·    */
/* dashboard)은 액션 안에서 세션을 다시 보지 않는다 — 관리자 쓰기만 getAdminContext 로 확인한다. */
/* 같은 관례를 따른다. 인자는 클라이언트가 보낸 값이라 주차는 parseFlow3dWeekParam·적재 목록으로,  */
/* cm 은 normalizeFlow3dCm 로 검증한다. 없는 주차는 「없는 주차입니다」를 던진다(화면이 잡는다).     */
/* ------------------------------------------------------------------ */

/** 재고 흐름 3D 탭 페이로드 — 뷰 A 캐시 + 요청한 CM 의 뷰 B 캐시. 둘 다 같은 주차 해석을 쓴다 */
export async function getFlow3dPayload(weekEnd?: string, cm: Flow3dCm = 'CM1'): Promise<Flow3dPayload> {
  const safeCm = normalizeFlow3dCm(cm);
  const context = await resolveWeek(weekEnd);
  const [plantMap, cmFlow] = await Promise.all([cachedPlantMap(context), cachedCmFlow(context, safeCm)]);
  return { plantMap, cmFlow, weeks: context.weeks, generatedAt: new Date().toISOString() };
}

/** 뷰 B 만 — CM 을 바꿀 때 쓴다. 뷰 A(BigQuery 무거운 쪽) 캐시는 건드리지 않는다 */
export async function getFlow3dCmFlow(weekEnd: string | undefined, cm: Flow3dCm): Promise<Flow3dCmFlow> {
  const safeCm = normalizeFlow3dCm(cm);
  const context = await resolveWeek(weekEnd);
  return cachedCmFlow(context, safeCm);
}
