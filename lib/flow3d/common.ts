/**
 * 재고 흐름 3D 탭 공용 — I/O 없는 순수 함수와 판정 기준
 *
 * 이 탭은 **새 기준을 만들지 않는다.** 금액·판정은 전부 기존 화면과 같은 원천·같은 함수에서 온다.
 *  - 완제품 재고·출고·생산 = `/weekly` 스냅샷(`snop_weekly_inventory_snapshots`) + `buildWeeklyBoard`
 *  - 자재 재고·발주·소요 = `/materials` 원천(`getMaterialFacts`·`getMaterialRequirements`)
 *  - 미납·ADS = `/delivery`·`/stock` 원천(`getDashboardData` → `analyzeSnopData`)
 * 여기에는 그 숫자를 장면 노드로 접는 데 필요한 공용 판정(소진일·부족 위험·노드 색)만 둔다.
 *
 * ⚠️ 판정 기준을 바꾸면 `buildFlow3dCriteria` 문구도 같이 고칠 것 — 화면에 그대로 노출된다
 *    (CLAUDE.md: 「판정 기준은 숨기지 않는다」, `describeRiskCriteria` 와 같은 원칙).
 * ⚠️ 'use server' 파일에서 import 되지만 여기 자체에는 I/O 가 없어야 `scripts/verify-flow3d.mjs` 로 검증된다.
 */

import { pickFallbackDispo, pickPrimaryDispo, type WeeklyPlant } from '@/lib/weekly/classification';
import { DEFAULT_THRESHOLDS } from '@/lib/material/allocation';
import type { IntegratedItem } from '@/types/analysis';
import type { MaterialFact, MaterialRequirementRow } from '@/types/material';
import type {
  Flow3dCriteria,
  Flow3dHealth,
  Flow3dMaterialClass,
  Flow3dTopItem,
} from '@/types/flow3d';

/* ------------------------------------------------------------------ */
/* 공장 대응                                                            */
/* ------------------------------------------------------------------ */

/**
 * 자재 플랜트(WERKS) → 공장(K1/K2/K3).
 *
 * 코드베이스에 이미 있는 대응을 그대로 옮긴 것이다 — `app/materials/materials-client.tsx:25-27`
 * (`1021: 1공장`, `1022: 3공장`, `1023: 2공장`), 생산계획 서비스 기준(K1=1021·K2=1023·K3=1022)과도 같다.
 *
 * ⚠️ CLAUDE.md 에 「즉석밥(K2) 쌀밥 M18 SKU 는 전부 1022 에만 등록돼 있다」는 기술이 있는데,
 *    그것은 **자재마스터(MM_MARD) 등록 플랜트**이지 생산 공장이 아니다.
 *    실측(2026-11-29, 최근 90일 MM_MB51 101-102 생산입고): M18 SKU 의 MM_MARD 등록은 1022 인데
 *    생산입고는 1023 에서 발생했다(44품목·578,803). M30~M32 도 전부 1023 등록·1023 생산.
 *    같은 기간 1022 의 생산입고는 라면 DISPO(88품목·6,182,570)뿐이다. 그래서 K2=1023 이 맞다.
 *
 * 1031 은 판매법인이라 생산 공장이 아니다 → 기타. 표에 없는 플랜트도 기타로 떨어뜨린다(지어내지 않는다).
 */
export const PLANT_BY_WERKS: Record<string, WeeklyPlant> = {
  '1021': 'K1',
  '1023': 'K2',
  '1022': 'K3',
};

export function plantOfWerks(werks?: string | null): WeeklyPlant {
  return PLANT_BY_WERKS[String(werks || '').trim()] || '기타';
}

export const FLOW3D_PLANT_ORDER: WeeklyPlant[] = ['K1', 'K2', 'K3', '기타'];

/* ------------------------------------------------------------------ */
/* 자재 단계                                                            */
/* ------------------------------------------------------------------ */

/** 자재코드 앞자리 → 단계. `lib/bom/explosion-sql.ts` `MATERIAL_CLASS_LABEL` 과 같은 기준(1~5만). */
const MATERIAL_CLASS_BY_PREFIX: Record<string, Flow3dMaterialClass> = {
  '1': '원재료',
  '2': '부재료',
  '3': '포장재',
  '4': '반제품',
  '5': '자사소재',
};

export const FLOW3D_MATERIAL_CLASSES: Flow3dMaterialClass[] = ['원재료', '부재료', '포장재', '반제품', '자사소재'];

/**
 * 금액을 낼 수 있는 단계. `/materials` 원천(`MATERIAL_CLASSES` = 1·2·3)이 원·부·포장재만 다루기 때문이다.
 * 반제품(4)·자사소재(5)는 노드는 세우되 금액 0 · UNKNOWN 으로 두고 엣지를 만들지 않는다(코디네이터 확인).
 */
export const FLOW3D_PRICED_MATERIAL_CLASSES: Flow3dMaterialClass[] = ['원재료', '부재료', '포장재'];

export const UNSOURCED_MATERIAL_REASON = '자재 원천(/materials)이 원·부·포장재(1~3 대역)만 다룸';

export function materialClassOf(materialCode?: string | null): Flow3dMaterialClass | null {
  return MATERIAL_CLASS_BY_PREFIX[String(materialCode || '').trim().slice(0, 1)] || null;
}

/* ------------------------------------------------------------------ */
/* 판정 임계값                                                          */
/* ------------------------------------------------------------------ */

/**
 * 「적체(SLOW)」 기준 소진일. `/materials` 과잉 기준(`DEFAULT_THRESHOLDS.excessMonths` = 3개월)을
 * 일수로 옮긴 값이다. 완제품에는 기존 화면에 임계값이 없어 같은 값을 쓴다 — 탭 안에서 기준을 둘로 만들지 않는다.
 */
export const FLOW3D_SLOW_COVERAGE_DAYS = DEFAULT_THRESHOLDS.excessMonths * 30;

/**
 * 리드타임(MM_ZMMR1140.PLIFZ)이 미등록인 자재의 판정 지평. 리드타임을 모르면 발주 시점을 못 정하므로
 * 이 기간만 버티는지 보고, **버텨도 「여유 있음」으로 표시하지 않는다**(healthReason 에 품목 수를 남긴다).
 */
export const FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS = 30;

/** 미납 경고를 HIGH 로 올리는 지연일. `/delivery` 의 지연 집계(`criticalDeliveryCount`, 7일 이상)와 같다. */
export const FLOW3D_BACKORDER_HIGH_DELAY_DAYS = 7;

/** 자재 소진·소요 일평균을 낼 때 쓰는 개월 수. `/materials` 기본 조회 기간(DEFAULT_THRESHOLDS)과 같다. */
export const FLOW3D_USAGE_MONTHS = DEFAULT_THRESHOLDS.usageLookbackMonths;

export const ADS_BASIS_TEXT = 'ADS = 납품출고 + 생산투입 순소요(MB51 261-262) 일평균(최근 90일, 음수는 0)';

/* ------------------------------------------------------------------ */
/* 완제품 신호 (/delivery·/stock 원천)                                  */
/* ------------------------------------------------------------------ */

/** 완제품 한 SKU 의 소진속도·미납. `analyzeSnopData` 결과(IntegratedItem)에서 그대로 옮긴다. */
export interface Flow3dProductSignal {
  code: string;
  name: string;
  unit: string;
  /** `/stock` 회전일과 같은 ADS(90). 음수 금지 */
  ads90: number;
  backorderQty: number;
  backorderValue: number;
  backorderOrderCount: number;
  maxDaysDelayed: number;
}

/**
 * `/delivery` 와 같은 판정을 쓰기 위해 미납은 **다시 계산하지 않고** `analyzeSnopData` 가 만든
 * `totalUnfulfilledQty`·`unfulfilledOrders` 를 그대로 옮긴다(1031·제외 저장위치·당일 이후 요청분 제외가 거기 있다).
 */
export function toProductSignals(items: IntegratedItem[]): Map<string, Flow3dProductSignal> {
  const map = new Map<string, Flow3dProductSignal>();
  items.forEach((item) => {
    const orders = item.unfulfilledOrders || [];
    map.set(item.code, {
      code: item.code,
      name: item.name,
      unit: item.unit || 'EA',
      ads90: Math.max(0, Number(item.inventory?.ads90) || 0),
      backorderQty: item.totalUnfulfilledQty > 0 ? item.totalUnfulfilledQty : 0,
      backorderValue: item.totalUnfulfilledQty > 0 ? item.totalUnfulfilledValue || 0 : 0,
      backorderOrderCount: item.totalUnfulfilledQty > 0 ? orders.length : 0,
      maxDaysDelayed: orders.reduce((max, order) => Math.max(max, Number(order.daysDelayed) || 0), 0),
    });
  });
  return map;
}

/**
 * 생산투입(MB51 261-262)만 있고 납품·재고·생산계획 행이 없는 SKU 의 ADS 보충.
 *
 * `analyzeSnopData` 는 납품·재고·생산계획에 나온 SKU 로만 IntegratedItem 을 만들어서, 다른 제품의 자재로만 쓰이는
 * 5·6 대역 SKU(교차 검토 실측 예: 50005762)는 순투입이 양수여도 신호 맵에 아예 없다 → 소진 0 으로 읽혔다.
 * lib/analysis.ts 는 고치지 않고 여기서 같은 식(최근 90일 순투입 합 ÷ 90, 음수는 0)으로 채운다.
 * 이미 신호가 있는 SKU 는 건드리지 않는다(거기엔 같은 원천의 투입분이 이미 들어 있다).
 */
export function supplementUsageOnlySignals(
  signals: Map<string, Flow3dProductSignal>,
  consumption: { MATNR: string; BUDAT: string; NET_QTY: number }[],
  todayYmd: string,
): { signals: Map<string, Flow3dProductSignal>; supplemented: string[] } {
  const from = ymdMinusDays(todayYmd, 90);
  const netByCode = new Map<string, number>();
  consumption.forEach((row) => {
    if (!row.MATNR || signals.has(row.MATNR) || row.BUDAT < from) return;
    netByCode.set(row.MATNR, (netByCode.get(row.MATNR) || 0) + (Number(row.NET_QTY) || 0));
  });
  const next = new Map(signals);
  const supplemented: string[] = [];
  netByCode.forEach((net, code) => {
    if (!(net > 0)) return;
    supplemented.push(code);
    next.set(code, {
      code,
      name: code,
      unit: 'EA',
      ads90: net / 90,
      backorderQty: 0,
      backorderValue: 0,
      backorderOrderCount: 0,
      maxDaysDelayed: 0,
    });
  });
  return { signals: next, supplemented };
}

/* ------------------------------------------------------------------ */
/* 날짜·주차                                                            */
/* ------------------------------------------------------------------ */

function ymdMinusDays(ymd: string, days: number): string {
  const date = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))));
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

function ymdMinusMonths(ymd: string, months: number): string {
  const date = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))));
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

/** 오늘(KST, yyyy-MM-dd) → 조회 구간. 액션과 검증이 같은 구간을 쓴다 */
export function flow3dDateWindow(todayIso: string) {
  const today = todayIso.replace(/-/g, '');
  const monthStart = `${today.slice(0, 6)}01`;
  const ninetyAgo = ymdMinusDays(today, 90);
  const usageFrom = ymdMinusMonths(today, FLOW3D_USAGE_MONTHS);
  const usageWindowDays = Math.round(
    (Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8)) -
      Date.UTC(+usageFrom.slice(0, 4), +usageFrom.slice(4, 6) - 1, +usageFrom.slice(6, 8))) / 86400000,
  );
  return {
    today,
    todayIso,
    monthStartIso: `${today.slice(0, 4)}-${today.slice(4, 6)}-01`,
    usageFrom,
    usageWindowDays,
    overdueCutoff: ymdMinusDays(today, 30),
    consumptionFrom: ninetyAgo < monthStart ? ninetyAgo : monthStart,
    /** 재고 0 자재 판정 대상 필터 = 최근 14일 실소진. 기준일(오늘)의 14일 전 ~ 어제 */
    recentFrom: ymdMinusDays(today, FLOW3D_RECENT_USAGE_DAYS),
    recentTo: ymdMinusDays(today, 1),
  };
}

/**
 * 요청 주차 형식 검증. 미지정(undefined·빈 문자열)이면 null = 최신 마감 주차.
 * 주어진 값은 YYYY-MM-DD · 실재 날짜 · 일요일이어야 하고, 아니면 `없는 주차입니다` 를 던진다
 * (조용히 최신 주차로 바꾸면 사용자는 고른 주차를 보고 있다고 믿는다). 적재 목록 포함 여부는 `assertWeekLoaded`.
 */
export function parseFlow3dWeekParam(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value);
  const fail = () => new Error(`없는 주차입니다: ${text.slice(0, 40)}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw fail();
  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw fail();
  if (date.getUTCDay() !== 0) throw fail();
  return text;
}

export function assertWeekLoaded(week: string, weeks: string[]) {
  if (!weeks.includes(week)) throw new Error(`없는 주차입니다: ${week}`);
}

/**
 * 원가팀 단가 최신 마감월(YYYYMM). **그 주차 스냅샷 전 행의 price_month 최댓값** — 적재 당시 원가팀 최신월이다
 * (단가는 최신월부터 역탐색하므로 전 SKU 중 한 행이라도 최신월을 받는다). 스냅샷에 값이 없으면 지금의 최신월 폴백.
 * 화면은 topItems.priceMonth 가 이것과 다르면 「과거월 단가」로 표시한다.
 */
export function latestPriceMonthOf(rows: { price_month: string | null }[], fallback: string | null): string | null {
  const months = rows.map((row) => String(row.price_month || '')).filter((month) => /^\d{6}$/.test(month));
  if (months.length) return months.reduce((max, month) => (month > max ? month : max));
  return fallback && /^\d{6}$/.test(fallback) ? fallback : null;
}

/* ------------------------------------------------------------------ */
/* 완제품 DISPO 마스터                                                  */
/* ------------------------------------------------------------------ */

export interface Flow3dDispoMasterRow {
  MATNR: string;
  CANDIDATES?: { DISPO: string; WERKS: string }[] | null;
  SALES_CANDIDATES?: { DISPO: string; WERKS: string }[] | null;
}

/**
 * `buildDispoMasterQuery`(lib/weekly/queries.ts) 결과 → SKU 별 대표 DISPO.
 *
 * 주간 적재(`lib/weekly/snapshot-builder.ts` buildWeeklySnapshotRows)와 **같은 선택 규칙**이다 —
 * 생산 플랜트 후보에서 `pickPrimaryDispo`, 없으면 판매법인 후보에서 `pickFallbackDispo`(상품 H01 만).
 * 스냅샷에 행이 없는 SKU(이번 주 재고·흐름이 없는 CM1 완제품, 미납만 있는 SKU)를 분류할 때만 쓴다.
 * 스냅샷 행의 `dispo` 가 있으면 그것이 항상 우선한다.
 */
export function toFgDispoMap(rows: Flow3dDispoMasterRow[]): Map<string, string> {
  const map = new Map<string, string>();
  rows.forEach((row) => {
    const code = String(row.MATNR || '').trim();
    if (!code) return;
    const primary = pickPrimaryDispo((row.CANDIDATES || []).map((candidate) => candidate.DISPO));
    const dispo = primary || pickFallbackDispo((row.SALES_CANDIDATES || []).map((candidate) => candidate.DISPO));
    if (dispo) map.set(code, dispo);
  });
  return map;
}

/* ------------------------------------------------------------------ */
/* 자재 소요·부족 위험                                                  */
/* ------------------------------------------------------------------ */

export const materialKeyOf = (werks: string, code: string) => `${werks}|${code}`;

/** 자재×공장별 최근 N개월 BOM 소요량 합계 (`/materials` 소요 집계를 제품계층 축에서 접은 것) */
export function requirementByMaterial(
  requirements: MaterialRequirementRow[],
  months: number = FLOW3D_USAGE_MONTHS,
): Map<string, number> {
  const map = new Map<string, number>();
  requirements.forEach((row) => {
    const key = materialKeyOf(row.werks, row.materialCode);
    map.set(key, (map.get(key) || 0) + (row.requirementsByMonths[months] || 0));
  });
  return map;
}

export interface MaterialShortageJudgement {
  severity: 'HIGH' | 'MEDIUM';
  /** 부족 수량 (자재 기본단위) */
  qty: number;
  reason: string;
}

const fmtQty = (value: number) => Math.round(value).toLocaleString('ko-KR');

/** BOM 소요가 실소진과 이 배수 이상 어긋날 때만 경고 사유에 참고값으로 적는다 */
export const FLOW3D_BOM_GAP_NOTE_RATIO = 3;

/** 재고 0 자재를 부족 판정 대상으로 둘지 보는 최근 실사용 창(일). 기준일(오늘 KST)의 14일 전 ~ 어제 */
export const FLOW3D_RECENT_USAGE_DAYS = 14;

/** 판정 대상 여부를 정하는 자재 한 건의 최소 정보 */
export interface ShortageCandidate {
  /** 가용재고(MM_MARD LABST 합) */
  onHand: number;
  /** 실소진 일평균 — 최근 3개월 (판정 속도) */
  dailyUsage: number;
  /** 최근 14일 실소진 순합 (재고 0 자재의 대상 여부 필터). 모르면 null */
  recentUsage14: number | null;
}

/**
 * 부족 판정 대상인지 — **판정 대상 규칙은 이 함수 하나**다(`judgeMaterialShortage` 첫 줄·제외 집계·리드타임 집계가 같이 쓴다).
 *
 *  1) 최근 3개월 실소진이 0 이면 대상 아님 — 소진이 없는 자재의 부족은 판단 근거가 없다.
 *  2) **가용재고가 0 이하이면 최근 14일 실소진 > 0 일 때만 대상.** 재고 0 을 판정에 넣자 3개월 전에 쓰고 끝난
 *     단종·대체·즉시입고(JIT) 자재까지 HIGH 로 잡혀(실측 HIGH 399건, 재고 0 신규 217건) 경고가 잡음에 묻혔다.
 *     14일은 「대상 여부」 필터일 뿐이고 소요 속도는 그대로 3개월 일평균이다(사용자 승인 규칙).
 *  3) 재고 > 0 자재는 1) 만 본다.
 */
export function isShortageJudgeable(candidate: ShortageCandidate): boolean {
  if (!(candidate.dailyUsage > 0)) return false;
  if (candidate.onHand <= 0) return (candidate.recentUsage14 ?? 0) > 0;
  return true;
}

/** 재고 0 · 3개월 실소진 있음 · 최근 14일 실소진 없음 = 「사용 중단·대체 추정」(경고 대신 건수만 센다) */
export function isDiscontinuedCandidate(candidate: ShortageCandidate): boolean {
  return candidate.dailyUsage > 0 && candidate.onHand <= 0 && !((candidate.recentUsage14 ?? 0) > 0);
}

/**
 * 자재 부족 위험 판정 — **기준은 이 함수 하나**이고 문구는 같은 파일의 `buildFlow3dCriteria` 가 그대로 노출한다.
 *
 *  - 대상 = `isShortageJudgeable`(3개월 실소진 > 0, 재고 0 이면 최근 14일 실소진 > 0 도 필요). 대상이 아니면 경고 0.
 *  - 소요 속도 = **실소진**(MB51 261 투입 − 262 취소, 그 자재 × 그 플랜트, 최근 3개월 일평균, 음수는 0).
 *    BOM 소요(완제품 생산실적 × BOM)는 BOX 생산실적·로트 기준 오등록에 취약해서(실측 30003429 즉석밥 용기:
 *    BOM 3개월 6,096만 vs 실사용 701만) 판정에 쓰지 않고, 3배 이상 어긋날 때 사유 문구에 참고값으로만 적는다.
 *    ADS 를 판매속도가 아니라 소진속도로 잡는 앱 원칙(CLAUDE.md)과 같은 방향이다.
 *  - 지평 L = 리드타임(PLIFZ) 일수. 미등록이면 30일(FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS).
 *  - L일 소요 = 일평균 실소진 × L
 *  - HIGH   : 가용재고 + 미입고 PO 잔량 < L일 소요  (발주가 들어와도 리드타임 안에 모자람)
 *  - MEDIUM : 가용재고 < L일 소요 ≤ 가용재고 + 미입고 PO (PO 입고가 늦으면 모자람 — 입고 확인 전제)
 */
export function judgeMaterialShortage(input: ShortageCandidate & {
  openPoQty: number;
  /** BOM 소요 일평균 (참고값 — 판정에 쓰지 않는다) */
  dailyBomRequirement: number;
  leadTimeDays: number | null;
  unit: string;
}): MaterialShortageJudgement | null {
  const { onHand, openPoQty, dailyUsage, dailyBomRequirement, leadTimeDays, unit } = input;
  if (!isShortageJudgeable(input)) return null;
  const horizon = leadTimeDays && leadTimeDays > 0 ? leadTimeDays : FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS;
  const horizonLabel =
    leadTimeDays && leadTimeDays > 0 ? `리드타임 ${horizon}일` : `리드타임 미등록 → ${horizon}일 기준`;
  const need = dailyUsage * horizon;
  const stock = Math.max(0, onHand);
  const po = Math.max(0, openPoQty);

  const ratio = dailyBomRequirement > 0 ? dailyBomRequirement / dailyUsage : 0;
  const bomNote =
    ratio >= FLOW3D_BOM_GAP_NOTE_RATIO || (ratio > 0 && ratio <= 1 / FLOW3D_BOM_GAP_NOTE_RATIO)
      ? ` · BOM 기준 소요는 ${fmtQty(dailyBomRequirement * horizon)}${unit} — 실소진과 ${
          ratio >= 1 ? ratio.toFixed(1) : (1 / ratio).toFixed(1)
        }배 차이`
      : '';
  const recentNote = onHand <= 0 ? ` · 최근 ${FLOW3D_RECENT_USAGE_DAYS}일 실사용 ${fmtQty(input.recentUsage14 ?? 0)}${unit}` : '';

  if (stock + po < need) {
    return {
      severity: 'HIGH',
      qty: need - stock - po,
      reason: `${horizonLabel} 실소진 ${fmtQty(need)}${unit} > 재고 ${fmtQty(stock)} + 미입고 PO ${fmtQty(po)}${recentNote}${bomNote}`,
    };
  }
  if (stock < need) {
    return {
      severity: 'MEDIUM',
      qty: need - stock,
      reason: `${horizonLabel} 실소진 ${fmtQty(need)}${unit} > 재고 ${fmtQty(stock)} — 미입고 PO ${fmtQty(po)} 입고 전제${recentNote}${bomNote}`,
    };
  }
  return null;
}

/** 리드타임 미등록으로 30일 기준 판정을 받는 자재인지 (판정 대상 중에서만 센다) */
export function isUnknownLeadTimeJudged(candidate: ShortageCandidate & { leadTimeDays: number | null }) {
  return isShortageJudgeable(candidate) && !(candidate.leadTimeDays && candidate.leadTimeDays > 0);
}

/** 판정 제외 집계 */
export interface ShortageExclusion {
  /** 최근 3개월 실소진 0 인 자재 */
  noUsageCount: number;
  /** 그중 BOM 소요가 잡힌 자재(기준정보 확인 대상) */
  noUsageWithBomCount: number;
  /** 재고 0 · 3개월 실소진 있음 · 최근 14일 실소진 없음 = 사용 중단·대체 추정 */
  discontinuedCount: number;
}

export function shortageExclusionOf(entries: (ShortageCandidate & { dailyRequirement: number })[]): ShortageExclusion {
  const noUsage = entries.filter((entry) => !(entry.dailyUsage > 0));
  return {
    noUsageCount: noUsage.length,
    noUsageWithBomCount: noUsage.filter((entry) => entry.dailyRequirement > 0).length,
    discontinuedCount: entries.filter(isDiscontinuedCandidate).length,
  };
}

/** 장면 과밀 방지 — 노드당 경고는 금액 큰 순 상위 이만큼만 payload 에 싣는다(건수는 healthReason 에 전체) */
export const FLOW3D_ALERTS_PER_NODE = 30;

/** 자재 일평균 실소진(MB51 261-262 순사용, `/materials` actualUsageByMonths). 음수 금지 */
export function materialDailyUsage(fact: MaterialFact, usageWindowDays: number): number {
  if (!(usageWindowDays > 0)) return 0;
  return Math.max(0, fact.actualUsageByMonths[FLOW3D_USAGE_MONTHS] || 0) / usageWindowDays;
}

/* ------------------------------------------------------------------ */
/* 노드 판정                                                            */
/* ------------------------------------------------------------------ */

/** 재고금액 ÷ 일평균 소진금액. 소진이 0 이면 null */
export function coverageDaysOf(stockValue: number, dailyConsumptionValue: number): number | null {
  if (!(dailyConsumptionValue > 0)) return null;
  return stockValue / dailyConsumptionValue;
}

/**
 * 노드 색 판정 — 문구는 같은 파일의 `buildFlow3dCriteria` 「노드 색」이 그대로 노출한다.
 *
 *  - RISK  = **HIGH 경고가 1건 이상**(미납 지연 7일+ · 재고+PO 로도 리드타임 안에 부족).
 *  - MEDIUM 경고만 있으면 색을 바꾸지 않는다 — 아래 기존 규칙(SLOW/NORMAL/UNKNOWN)을 그대로 따르고
 *    healthReason 에 「중간 N건」만 붙인다(입고 확인 전제·지연 7일 미만은 즉시 결품이 아니다).
 *  - SLOW  = 소진일 > 기준 또는 재고는 있는데 최근 소진 0.
 *  - UNKNOWN = 재고금액 0·단가없음·소진 원천 실패로 판정 불가.
 * 건수는 payload 에 싣는 상위 30건이 아니라 **전체**다(넘으면 「상위 30건 표시」).
 */
export function judgeNodeHealth(input: {
  highCount: number;
  mediumCount: number;
  /** 예: '미납', '부족 위험'. 생략하면 '결품 경고' */
  alertLabel?: string;
  stockValue: number;
  coverageDays: number | null;
  unpricedItemCount: number;
  signalsAvailable: boolean;
}): { health: Flow3dHealth; healthReason?: string } {
  const { highCount, mediumCount, stockValue, coverageDays, unpricedItemCount, signalsAvailable } = input;
  const label = input.alertLabel || '결품 경고';
  const total = highCount + mediumCount;
  const capped = total > FLOW3D_ALERTS_PER_NODE ? `(상위 ${FLOW3D_ALERTS_PER_NODE}건 표시)` : '';
  if (highCount > 0) {
    return {
      health: 'RISK',
      healthReason: `${label} ${total}건${capped} — HIGH ${highCount}${mediumCount ? ` · 중간 ${mediumCount}` : ''}`,
    };
  }
  const base = ((): { health: Flow3dHealth; healthReason?: string } => {
    if (!signalsAvailable) return { health: 'UNKNOWN', healthReason: '소진속도(ADS) 원천 조회 실패' };
    if (!(stockValue > 0)) {
      return {
        health: 'UNKNOWN',
        healthReason: unpricedItemCount > 0 ? `단가없음 ${unpricedItemCount}품목 — 금액 판정 불가` : '재고금액 0',
      };
    }
    if (coverageDays === null) return { health: 'SLOW', healthReason: '재고는 있는데 최근 소진 0' };
    if (coverageDays > FLOW3D_SLOW_COVERAGE_DAYS) {
      return { health: 'SLOW', healthReason: `소진일 ${Math.round(coverageDays)}일 > 기준 ${FLOW3D_SLOW_COVERAGE_DAYS}일` };
    }
    return { health: 'NORMAL' };
  })();
  if (mediumCount === 0) return base;
  const mediumNote = `${label} 중간 ${mediumCount}건${capped}`;
  return { health: base.health, healthReason: [base.healthReason, mediumNote].filter(Boolean).join(' · ') };
}

/** 경고 목록 → HIGH/MEDIUM 건수 */
export function severityCounts(alerts: { severity: 'HIGH' | 'MEDIUM' }[]) {
  const highCount = alerts.filter((alert) => alert.severity === 'HIGH').length;
  return { highCount, mediumCount: alerts.length - highCount };
}

export const TOP_ITEM_LIMIT = 10;

export function topItemsOf(items: Flow3dTopItem[]): Flow3dTopItem[] {
  return [...items].sort((a, b) => b.value - a.value).slice(0, TOP_ITEM_LIMIT);
}

/* ------------------------------------------------------------------ */
/* 판정 기준 문구                                                        */
/* ------------------------------------------------------------------ */

export interface Flow3dCriteriaContext {
  /** 미납 판정 구간 라벨. 예: '2026-11-01~2026-11-28 납품요청분' */
  backorderWindowLabel: string;
  /** 리드타임 미등록으로 30일 기준 판정을 받은 자재 수 (그 뷰의 자재 범위 중 판정 대상) */
  unknownLeadTimeCount: number;
  /** 실소진 0 으로 부족 판정에서 뺀 자재 (그 뷰의 자재 범위 기준) */
  exclusion: ShortageExclusion;
  /** 원천 조회 실패 등 판정이 비어 있는 이유 */
  notes?: string[];
}

/**
 * 판정 기준 — 화면에 그대로 노출한다. 판정 함수(judgeMaterialShortage·judgeNodeHealth)와 한 파일에 둬서
 * 기준을 바꿀 때 문구가 함께 보이게 한다.
 */
export function buildFlow3dCriteria(context: Flow3dCriteriaContext, extra: Flow3dCriteria['items'] = []): Flow3dCriteria {
  const items: Flow3dCriteria['items'] = [
    {
      label: '창고 범위',
      text:
        '창고 범위: 플랜트+물류(FBH)+기타창고. /weekly 에서 기타창고까지 켠 것과 같은 숫자이며, ' +
        '/weekly 기본 화면(플랜트+물류)보다 기타창고만큼 크다. 저장위치 3000 은 제외(완제품 물류 이중계상 방지). ' +
        '자재는 /materials 와 같이 저장위치 전체(3000 제외 규칙은 완제품 FBH 미러용이라 자재엔 해당 없음).',
    },
    {
      label: '단가 기준',
      text:
        '자재 단가는 이동평균가(MM_ZMMR1140.VERPR, /materials 와 같음), 완제품 단가는 원가팀 기말재고 단가(/weekly 와 같음) — ' +
        '두 단가 기준이 다르다. 단가가 없는 품목은 금액 0 으로 두지 않고 「단가없음 N품목」으로 따로 센다.',
    },
    {
      label: '자재 금액 범위',
      text: `자재 금액 범위: 원·부·포장재(1~3 대역)만. 반제품(4)·자사소재(5)는 ${UNSOURCED_MATERIAL_REASON}이라 금액·흐름을 만들지 않는다.`,
    },
    {
      label: '소진속도',
      text:
        `완제품: ${ADS_BASIS_TEXT} — /stock 회전일과 같은 값. 납품·재고 없이 생산투입만 있는 SKU 도 같은 식으로 채운다. ` +
        `자재: MB51 261 투입 − 262 취소 순사용 최근 ${FLOW3D_USAGE_MONTHS}개월 일평균(음수는 0, /materials 와 같은 원천). ` +
        '품목 소진일 = 재고수량 ÷ 일평균 소진수량. 노드 소진일 = 재고금액 ÷ Σ(일평균 소진수량 × 그 재고의 금액/수량) — ' +
        '분자·분모가 같은 배치·플랜트별 원가를 쓴다(대표단가로 나누지 않는다).',
    },
    {
      label: '노드 색',
      text:
        `빨강(RISK) = HIGH 경고(미납 지연 ${FLOW3D_BACKORDER_HIGH_DELAY_DAYS}일 이상 · 재고+미입고 PO 로도 리드타임 안에 부족)가 1건 이상. ` +
        'MEDIUM 경고만 있으면 색은 아래 규칙대로 두고 사유에 「중간 N건」만 붙인다. ' +
        `주황(SLOW) = 소진일 > ${FLOW3D_SLOW_COVERAGE_DAYS}일(/materials 과잉 기준 ${DEFAULT_THRESHOLDS.excessMonths}개월) 또는 재고는 있는데 최근 소진 0. ` +
        '회색(UNKNOWN) = 재고금액 0·단가없음·원천 미제공으로 판정 불가. 그 밖은 정상(NORMAL).',
    },
    {
      label: '완제품 미납',
      text:
        `/delivery 와 같은 판정 — 납품요청 수량 − 실납품 수량 > 0 인 주문(${context.backorderWindowLabel}). ` +
        '판매법인(1031)·매출이월/이관 저장위치(1110·2141·2143·2240·2243)·오늘 이후 요청분은 제외. ' +
        `최장 지연 ${FLOW3D_BACKORDER_HIGH_DELAY_DAYS}일 이상이면 HIGH. 미납은 선택 주차와 무관한 현재 기준이다.`,
    },
    {
      label: '자재 부족 위험',
      text:
        '지평 L = 리드타임(MM_ZMMR1140.PLIFZ) 일수, L일 소요 = 최근 ' +
        `${FLOW3D_USAGE_MONTHS}개월 실소진(MB51 261 투입 − 262 취소, 그 자재 × 그 플랜트, 음수는 0)의 일평균 × L. ` +
        'HIGH = 가용재고 + 미입고 PO 잔량 < L일 소요. MEDIUM = 가용재고 < L일 소요 ≤ 가용재고 + 미입고 PO(입고 확인 전제). ' +
        `BOM 기준 소요(완제품 생산실적 × BOM, /materials 와 같음)는 판정에 쓰지 않고, 실소진과 ${FLOW3D_BOM_GAP_NOTE_RATIO}배 이상 차이 날 때만 사유에 참고값으로 적는다. ` +
        `리드타임 미등록 자재는 ${FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS}일 기준으로만 판정하며, 경고가 없어도 「여유 있음」으로 보지 않는다` +
        `(이 범위 ${context.unknownLeadTimeCount.toLocaleString('ko-KR')}품목). ` +
        '미입고 PO 는 PO 아이템(EBELN+EBELP)으로 접은 뒤 납기 30일 초과 경과분을 뺀 잔량이다. 부족 위험은 선택 주차와 무관한 현재 기준이다. ' +
        `노드당 경고는 금액 큰 순 상위 ${FLOW3D_ALERTS_PER_NODE}건만 표시하고 전체 건수는 노드 사유에 적는다.`,
    },
    {
      label: '부족 판정 제외',
      text:
        `최근 ${FLOW3D_USAGE_MONTHS}개월 실소진이 없는 자재 ${context.exclusion.noUsageCount.toLocaleString('ko-KR')}품목은 부족 판정 제외 — ` +
        `그중 BOM 소요가 잡힌 ${context.exclusion.noUsageWithBomCount.toLocaleString('ko-KR')}품목은 기준정보 확인 대상. ` +
        `재고 0 이고 최근 2주(${FLOW3D_RECENT_USAGE_DAYS}일 전~어제) 실사용이 없는 자재 ${context.exclusion.discontinuedCount.toLocaleString('ko-KR')}품목은 ` +
        '사용 중단·대체 추정으로 부족 판정 제외(재고 0 자재는 최근 2주 실사용이 있을 때만 판정한다. 소요 속도는 그대로 3개월 일평균).',
    },
    ...extra,
  ];
  (context.notes || []).forEach((note) => items.push({ label: '주의', text: note }));
  return { items };
}
