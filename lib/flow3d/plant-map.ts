/**
 * 뷰 A 「공장 적치·출고 맵」 — I/O 없는 순수 함수
 *
 * 완제품 금액은 **`buildWeeklyBoard`(lib/weekly/board.ts) 결과 행을 공장별로 접기만 한다.**
 * 집계 코어(accumulateCurrent·totalsOf)를 복사하지 않으므로 공장 합계 = /weekly 팀별 합계가
 * 구조적으로 보장된다(verify:flow3d [1]). SKU 단위(Top 10·단가없음·소진일)만 export 된
 * `categoryOfMaterial`·`plantOfCategory` 로 같은 판정을 다시 쓴다(`classifyRow` 와 같은 두 줄).
 *
 * 자재 금액은 `/materials` 원천(`MaterialFact`, MM_MARD 가용재고 × MM_ZMMR1140 이동평균가)을 그대로 쓴다.
 * 자재의 공장은 WERKS 로 정한다(`plantOfWerks`, 근거는 lib/flow3d/common.ts).
 */

import { buildWeeklyBoard, resolveCm, type WeeklyBoardResult, type WeeklySnapshotRow } from '@/lib/weekly/board';
import {
  categoryOfMaterial,
  plantOfCategory,
  WEEKLY_STORAGE_SCOPE_LABELS,
  type WeeklyCategory,
  type WeeklyCm,
  type WeeklyPlant,
  type WeeklyStorageScope,
} from '@/lib/weekly/classification';
import { weekRangeOf } from '@/lib/weekly/week';
import type { MaterialFact, MaterialRequirementRow } from '@/types/material';
import type {
  Flow3dAlert,
  Flow3dEdge,
  Flow3dMaterialClass,
  Flow3dNode,
  Flow3dPlantMap,
  Flow3dTopItem,
} from '@/types/flow3d';
import {
  buildFlow3dCriteria,
  coverageDaysOf,
  FLOW3D_ALERTS_PER_NODE,
  FLOW3D_BACKORDER_HIGH_DELAY_DAYS,
  FLOW3D_MATERIAL_CLASSES,
  FLOW3D_PLANT_ORDER,
  FLOW3D_PRICED_MATERIAL_CLASSES,
  FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS,
  FLOW3D_USAGE_MONTHS,
  isUnknownLeadTimeJudged,
  judgeMaterialShortage,
  judgeNodeHealth,
  severityCounts,
  materialClassOf,
  materialDailyUsage,
  materialKeyOf,
  plantOfWerks,
  requirementByMaterial,
  shortageExclusionOf,
  topItemsOf,
  UNSOURCED_MATERIAL_REASON,
  type Flow3dProductSignal,
} from '@/lib/flow3d/common';

/** 이 탭의 창고 범위 = 3그룹 전부(코디네이터 확인). 저장위치 3000 은 적재 단계에서 이미 빠져 있다 */
export const FLOW3D_SCOPES: WeeklyStorageScope[] = ['PLANT', 'LOGISTICS', 'OTHER'];

const PLANT_LABEL: Record<WeeklyPlant, string> = {
  K1: 'K1 1공장',
  K2: 'K2 2공장',
  K3: 'K3 3공장',
  기타: '기타(상품·미분류)',
};

/* ------------------------------------------------------------------ */
/* 공용 — 뷰 B 도 쓴다                                                   */
/* ------------------------------------------------------------------ */

/** 주간 흐름 라벨. 예: '2026-11-16~11-22 (주간)' */
export function weeklyPeriodLabel(weekEnd: string) {
  const range = weekRangeOf(weekEnd);
  return `${range.weekStart}~${range.weekEnd.slice(5)} (주간)`;
}

export function materialPeriodLabel() {
  return `최근 ${FLOW3D_USAGE_MONTHS}개월 주평균`;
}

/**
 * SKU → 카테고리·공장·CM. `/weekly` 의 `classifyRow` + `resolveCm` 과 같은 판정이다.
 * 스냅샷 행의 dispo 가 있으면 그것을, 없으면(스냅샷에 행이 없는 SKU) DISPO 마스터 값을 쓴다.
 */
export function skuSegmentOf(
  code: string,
  dispo: string | null | undefined,
  cmMapping: Map<string, WeeklyCm>,
): { category: WeeklyCategory; plant: WeeklyPlant; cm: WeeklyCm } {
  const category = categoryOfMaterial(code, dispo);
  return { category, plant: plantOfCategory(category), cm: resolveCm(code, category, cmMapping) };
}

/** 스냅샷 행에서 SKU → dispo. 같은 SKU 의 창고그룹 행은 같은 dispo 를 들고 있다 */
export function snapshotDispoMap(rows: WeeklySnapshotRow[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  rows.forEach((row) => {
    if (!map.has(row.material_code) || (!map.get(row.material_code) && row.dispo)) {
      map.set(row.material_code, row.dispo);
    }
  });
  return map;
}

/**
 * SKU → 분류에 쓸 dispo. **스냅샷에 행이 있으면 그 행의 dispo 를 그대로 쓴다(null 이어도)** — buildWeeklyBoard 의
 * classifyRow 와 같은 입력이라 /weekly 와 같은 칸에 떨어진다. null 을 마스터 값으로 메우면 임시 카테고리표·기타로
 * 가야 할 SKU 가 라이브 DISPO 로 재분류돼 /weekly 와 갈린다. 스냅샷에 없는 SKU 만 DISPO 마스터로 폴백한다.
 */
export function createDispoResolver(current: WeeklySnapshotRow[], fgDispo: Map<string, string>) {
  const rowDispo = snapshotDispoMap(current);
  return (code: string): string | null => (rowDispo.has(code) ? rowDispo.get(code) ?? null : fgDispo.get(code) ?? null);
}

export function inScope(row: WeeklySnapshotRow) {
  return FLOW3D_SCOPES.includes(row.storage_scope);
}

export interface ProductRowSummary {
  /** SKU 행에서 다시 더한 재고금액 — 노드 금액은 board 값을 쓰고 이 값은 검산용이다 */
  stockValue: number;
  /** 일평균 소진금액 = Σ ADS(90) × (그 행 재고수량 ÷ SKU 전체 재고수량) × (그 행 금액 ÷ 그 행 수량) = Σ ADS × 행 금액 ÷ SKU 전체 수량 */
  dailyConsumptionValue: number;
  unpricedItemCount: number;
  topItems: Flow3dTopItem[];
}

/**
 * 완제품 행 묶음 → 소진일·단가없음·Top 10.
 *
 * ADS 는 SKU 단위라 창고그룹으로 못 나눈다. 그래서 그 SKU 의 재고수량 비율로 노드에 나눠 싣는다 —
 * 노드 합을 다시 더하면 SKU 의 소진금액과 같다. 재고가 없는 SKU 의 소진은 싣지 않는다(소진일은 「이 재고가 며칠 치인가」다).
 * 단가없음 = 재고수량이 있는데 원가팀 기말재고 단가가 없는 SKU(`price_source !== 'ENDING_INVENTORY'`, /weekly 와 같은 판정).
 */
export function summarizeProductRows(
  rows: WeeklySnapshotRow[],
  skuTotalQty: Map<string, number>,
  signals: Map<string, Flow3dProductSignal> | null,
): ProductRowSummary {
  const byCode = new Map<string, { item: Flow3dTopItem; qty: number }>();
  const unpriced = new Set<string>();
  let stockValue = 0;
  let dailyConsumptionValue = 0;

  rows.forEach((row) => {
    const qty = Number(row.stock_qty) || 0;
    const value = Number(row.stock_value) || 0;
    stockValue += value;
    if (qty > 0 && row.price_source !== 'ENDING_INVENTORY') unpriced.add(row.material_code);

    const ads = signals?.get(row.material_code)?.ads90 || 0;
    const totalQty = skuTotalQty.get(row.material_code) || 0;
    if (ads > 0 && totalQty > 0 && qty > 0) {
      // 분모를 그 행 재고의 실제 원가(배치·플랜트별)로 환산한다 — 분자(재고금액)와 같은 단가라 소진일이 수량 기준과 일치한다.
      // SKU 대표단가(unit_price)로 나누면 플랜트별 단가가 다른 SKU 에서 분자·분모가 어긋났다(교차 검토 지적).
      dailyConsumptionValue += (ads * value) / totalQty;
    }

    const entry = byCode.get(row.material_code) || {
      item: {
        code: row.material_code,
        name: row.product_name || row.material_code,
        value: 0,
        qty: 0,
        unit: row.unit || 'EA',
        coverageDays: null,
        priceMonth: row.price_month || null,
      },
      qty: 0,
    };
    entry.item.value += value;
    entry.item.qty += qty;
    entry.qty += qty;
    byCode.set(row.material_code, entry);
  });

  const items = [...byCode.values()].map(({ item }) => {
    const ads = signals?.get(item.code)?.ads90 || 0;
    return { ...item, coverageDays: ads > 0 ? item.qty / ads : null };
  });

  return { stockValue, dailyConsumptionValue, unpricedItemCount: unpriced.size, topItems: topItemsOf(items) };
}

/** SKU 별 3그룹 전체 재고수량 (ADS 를 노드에 나눠 싣는 분모) */
export function skuTotalQtyOf(rows: WeeklySnapshotRow[]): Map<string, number> {
  const map = new Map<string, number>();
  rows.forEach((row) => {
    const qty = Number(row.stock_qty) || 0;
    if (qty > 0) map.set(row.material_code, (map.get(row.material_code) || 0) + qty);
  });
  return map;
}

/** 출하 노드 Top 10 — 주간 출고금액 기준 */
export function shipmentTopItems(rows: WeeklySnapshotRow[]): Flow3dTopItem[] {
  const byCode = new Map<string, Flow3dTopItem>();
  rows.forEach((row) => {
    if (!row.shipped_value && !row.shipped_qty) return;
    const entry = byCode.get(row.material_code) || {
      code: row.material_code,
      name: row.product_name || row.material_code,
      value: 0,
      qty: 0,
      unit: row.unit || 'EA',
      coverageDays: null,
      priceMonth: row.price_month || null,
    };
    entry.value += Number(row.shipped_value) || 0;
    entry.qty += Number(row.shipped_qty) || 0;
    byCode.set(row.material_code, entry);
  });
  return topItemsOf([...byCode.values()]);
}

/** board 행을 조건으로 접는다. hasPrevious 가 false 면 전주 재고는 null(0 으로 보이면 증감이 재고 전액으로 튄다) */
export function foldBoardRows(board: WeeklyBoardResult, match: (row: WeeklyBoardResult['rows'][number]) => boolean) {
  const rows = board.rows.filter(match);
  return {
    stockValue: rows.reduce((sum, row) => sum + row.stockValue, 0),
    previousStockValue: board.hasPrevious ? rows.reduce((sum, row) => sum + row.previousStockValue, 0) : null,
    shippedValue: rows.reduce((sum, row) => sum + row.shippedValue, 0),
    producedValue: rows.reduce((sum, row) => sum + row.producedValue, 0),
    categories: [...new Set(rows.map((row) => row.category))],
  };
}

/** 미납 경고 한 건. `/delivery` 가 만든 미납 수량·금액을 그대로 옮긴다 */
export function backorderAlertOf(signal: Flow3dProductSignal, nodeId: string): Flow3dAlert {
  return {
    id: `backorder:${nodeId}:${signal.code}`,
    kind: 'BACKORDER',
    nodeId,
    code: signal.code,
    name: signal.name,
    qty: signal.backorderQty,
    unit: signal.unit,
    value: signal.backorderValue > 0 ? signal.backorderValue : null,
    reason: `미납 ${signal.backorderOrderCount}건 · 최장 지연 ${signal.maxDaysDelayed}일`,
    severity: signal.maxDaysDelayed >= FLOW3D_BACKORDER_HIGH_DELAY_DAYS ? 'HIGH' : 'MEDIUM',
  };
}

/**
 * 장면 과밀 방지 — 노드마다 금액 큰 순 상위 30건만 싣는다(금액 없는 경고는 뒤로).
 * 전체 건수는 노드 healthReason(「부족 위험 N건(상위 30건 표시)」)과 totals 에 남으므로 숨겨지지 않는다.
 */
export function capAlertsPerNode(alerts: Flow3dAlert[], limit = FLOW3D_ALERTS_PER_NODE): Flow3dAlert[] {
  const byNode = new Map<string, Flow3dAlert[]>();
  alerts.forEach((alert) => byNode.set(alert.nodeId, [...(byNode.get(alert.nodeId) || []), alert]));
  const kept = [...byNode.values()].flatMap((list) =>
    [...list].sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.qty - a.qty).slice(0, limit),
  );
  return sortAlerts(kept);
}

export function sortAlerts(alerts: Flow3dAlert[]): Flow3dAlert[] {
  return [...alerts].sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === 'HIGH' ? -1 : 1) || (b.value ?? 0) - (a.value ?? 0),
  );
}

/* ------------------------------------------------------------------ */
/* 자재 집계 — 뷰 A·B 공용                                               */
/* ------------------------------------------------------------------ */

/** 자재 한 건 (자재 × 공장). 뷰 B 는 CM1 지분(share)을 곱해 쓴다 */
export interface Flow3dMaterialEntry {
  key: string;
  materialCode: string;
  materialName: string;
  werks: string;
  materialClass: Flow3dMaterialClass;
  unit: string;
  onHand: number;
  openPoQty: number;
  unitPrice: number;
  stockValue: number;
  leadTimeDays: number | null;
  /** MB51 261-262 순사용 일평균 */
  dailyUsage: number;
  /** BOM 소요 일평균 (부족 판정 사유의 참고값) */
  dailyRequirement: number;
  /** 최근 14일 실소진 순합 — 재고 0 자재의 판정 대상 필터(isShortageJudgeable). 원천에 없으면 null */
  recentUsage14: number | null;
}

/**
 * `/materials` 원천 → 자재 목록. 재고·발주가 있는 자재(fact) + 재고·발주는 없지만 최근 소요가 있는 자재.
 * 후자는 `allocateMaterials` 가 requirement 만으로 행을 만드는 것과 같은 범위다(그 화면에서도 보인다).
 */
export function buildMaterialEntries(
  facts: (MaterialFact & { recentUsage14?: number })[],
  requirements: MaterialRequirementRow[],
  usageWindowDays: number,
): Flow3dMaterialEntry[] {
  const reqByKey = requirementByMaterial(requirements);
  const reqMeta = new Map<string, MaterialRequirementRow>();
  requirements.forEach((row) => {
    const key = materialKeyOf(row.werks, row.materialCode);
    if (!reqMeta.has(key)) reqMeta.set(key, row);
  });
  const perDay = (value: number) => (usageWindowDays > 0 ? Math.max(0, value) / usageWindowDays : 0);

  const entries = new Map<string, Flow3dMaterialEntry>();
  facts.forEach((fact) => {
    const materialClass = materialClassOf(fact.materialCode);
    if (!materialClass) return;
    const key = materialKeyOf(fact.werks, fact.materialCode);
    entries.set(key, {
      key,
      materialCode: fact.materialCode,
      materialName: fact.materialName || reqMeta.get(key)?.materialName || fact.materialCode,
      werks: fact.werks,
      materialClass,
      unit: fact.unit || 'EA',
      onHand: fact.onHand,
      openPoQty: fact.openPoQty,
      unitPrice: fact.unitPrice,
      stockValue: fact.stockValue,
      leadTimeDays: fact.leadTimeDays,
      dailyUsage: materialDailyUsage(fact, usageWindowDays),
      dailyRequirement: perDay(reqByKey.get(key) || 0),
      recentUsage14: typeof fact.recentUsage14 === 'number' ? fact.recentUsage14 : null,
    });
  });

  reqByKey.forEach((requirement, key) => {
    if (entries.has(key) || !(requirement > 0)) return;
    const meta = reqMeta.get(key)!;
    const materialClass = materialClassOf(meta.materialCode);
    if (!materialClass) return;
    entries.set(key, {
      key,
      materialCode: meta.materialCode,
      materialName: meta.materialName || meta.materialCode,
      werks: meta.werks,
      materialClass,
      unit: meta.baseUom || meta.bomUom || 'EA',
      onHand: 0,
      openPoQty: 0,
      unitPrice: 0,
      stockValue: 0,
      // 재고 행이 없으면 마스터 조인도 없어 리드타임을 모른다 → 30일 기준으로만 판정한다
      leadTimeDays: null,
      dailyUsage: 0,
      dailyRequirement: perDay(requirement),
      recentUsage14: 0,
    });
  });

  return [...entries.values()];
}

/** 자재 부족 경고. 수량은 자재 전체 기준이다(자재마다 단위가 달라 합산하지 않는다) */
export function shortageAlertOf(entry: Flow3dMaterialEntry, nodeId: string, reasonSuffix = ''): Flow3dAlert | null {
  const judged = judgeMaterialShortage({
    onHand: entry.onHand,
    openPoQty: entry.openPoQty,
    dailyUsage: entry.dailyUsage,
    recentUsage14: entry.recentUsage14,
    dailyBomRequirement: entry.dailyRequirement,
    leadTimeDays: entry.leadTimeDays,
    unit: entry.unit,
  });
  if (!judged) return null;
  return {
    id: `shortage:${nodeId}:${entry.werks}:${entry.materialCode}`,
    kind: 'MATERIAL_SHORTAGE',
    nodeId,
    code: entry.materialCode,
    name: entry.materialName,
    qty: judged.qty,
    unit: entry.unit,
    value: entry.unitPrice > 0 ? judged.qty * entry.unitPrice : null,
    reason: `${judged.reason} (${entry.werks})${reasonSuffix}`,
    severity: judged.severity,
  };
}

export interface MaterialNodeAccumulator {
  stockValue: number;
  dailyConsumptionValue: number;
  unpriced: Set<string>;
  unknownLeadTime: Set<string>;
  items: Flow3dTopItem[];
  alerts: Flow3dAlert[];
}

export const createMaterialAccumulator = (): MaterialNodeAccumulator => ({
  stockValue: 0,
  dailyConsumptionValue: 0,
  unpriced: new Set(),
  unknownLeadTime: new Set(),
  items: [],
  alerts: [],
});

/** 자재 한 건을 노드에 싣는다. share 는 뷰 B 의 CM1 지분(뷰 A 는 1) */
export function accumulateMaterial(
  target: MaterialNodeAccumulator,
  entry: Flow3dMaterialEntry,
  share: number,
  alert: Flow3dAlert | null,
) {
  const value = entry.stockValue * share;
  const qty = entry.onHand * share;
  target.stockValue += value;
  if (entry.unitPrice > 0) target.dailyConsumptionValue += entry.dailyUsage * entry.unitPrice * share;
  if (entry.onHand > 0 && !(entry.unitPrice > 0)) target.unpriced.add(entry.key);
  if (isUnknownLeadTimeJudged(entry)) target.unknownLeadTime.add(entry.key);
  if (alert) target.alerts.push(alert);
  if (entry.onHand !== 0 || value !== 0) {
    target.items.push({
      code: entry.materialCode,
      name: `${entry.materialName} (${entry.werks})`,
      value,
      qty,
      unit: entry.unit,
      coverageDays: entry.dailyUsage > 0 ? entry.onHand / entry.dailyUsage : null,
      // 자재 단가는 이동평균가라 마감월이 없다 — 화면은 null 을 「이동평균가」로 읽는다
      priceMonth: null,
    });
  }
}

/** 누적이 끝난 자재 노드 → 장면 노드 */
export function materialNodeOf(
  id: string,
  label: string,
  plant: WeeklyPlant,
  materialClass: Flow3dMaterialClass,
  acc: MaterialNodeAccumulator | undefined,
): Flow3dNode {
  if (!FLOW3D_PRICED_MATERIAL_CLASSES.includes(materialClass)) {
    return {
      id,
      kind: 'MATERIAL_STAGE',
      label,
      plant,
      materialClass,
      stockValue: 0,
      previousStockValue: null,
      unpricedItemCount: 0,
      coverageDays: null,
      health: 'UNKNOWN',
      healthReason: UNSOURCED_MATERIAL_REASON,
      topItems: [],
    };
  }
  const stockValue = acc?.stockValue || 0;
  const coverageDays = coverageDaysOf(stockValue, acc?.dailyConsumptionValue || 0);
  const unpricedItemCount = acc?.unpriced.size || 0;
  const judged = judgeNodeHealth({
    ...severityCounts(acc?.alerts || []),
    alertLabel: '부족 위험',
    stockValue,
    coverageDays,
    unpricedItemCount,
    signalsAvailable: true,
  });
  const unknownLeadTime = acc?.unknownLeadTime.size || 0;
  const leadTimeNote =
    unknownLeadTime > 0
      ? `리드타임 미등록 ${unknownLeadTime}품목 — ${FLOW3D_UNKNOWN_LEAD_TIME_HORIZON_DAYS}일 기준으로만 판정(여유 단정 불가)`
      : '';
  return {
    id,
    kind: 'MATERIAL_STAGE',
    label,
    plant,
    materialClass,
    stockValue,
    // 자재는 주간 이력이 없다(MM_MARD 는 「지금」 재고만 준다)
    previousStockValue: null,
    unpricedItemCount,
    coverageDays,
    health: judged.health,
    healthReason: [judged.healthReason, leadTimeNote].filter(Boolean).join(' · ') || undefined,
    topItems: topItemsOf(acc?.items || []),
  };
}

/* ------------------------------------------------------------------ */
/* 뷰 A 빌더                                                            */
/* ------------------------------------------------------------------ */

export interface Flow3dWeekInput {
  weekEnd: string;
  capturedAt: string | null;
  current: WeeklySnapshotRow[];
  /** 직전 주차가 연속(1주 전)일 때만 채운다. 아니면 빈 배열 → 전주 재고 null */
  previous: WeeklySnapshotRow[];
  cmMapping: Map<string, WeeklyCm>;
  /** 스냅샷에 행이 없는 SKU 를 분류하기 위한 DISPO 마스터(toFgDispoMap) */
  fgDispo: Map<string, string>;
  /** /delivery·/stock 원천. 조회 실패면 null → 소진일·미납 판정 불가로 표시 */
  productSignals: Map<string, Flow3dProductSignal> | null;
  materialFacts: MaterialFact[];
  materialRequirements: MaterialRequirementRow[];
  /** 자재 소진·소요 일평균의 분모(최근 3개월의 실제 일수) */
  usageWindowDays: number;
  backorderWindowLabel: string;
  notes?: string[];
  /** 원가팀 단가 최신 마감월(YYYYMM) — latestPriceMonthOf */
  latestPriceMonth: string | null;
}

export function buildPlantMap(input: Flow3dWeekInput): Flow3dPlantMap {
  const { weekEnd, capturedAt, current, previous, cmMapping, fgDispo, productSignals } = input;
  const periodLabel = weeklyPeriodLabel(weekEnd);

  // 공장·창고 금액은 board 행에서만 낸다 — /weekly 와 같은 집계 코어
  const boardAll = buildWeeklyBoard({ current, previous, cmMapping, scopes: FLOW3D_SCOPES });
  const boardByScope = new Map(
    FLOW3D_SCOPES.map((scope) => [scope, buildWeeklyBoard({ current, previous, cmMapping, scopes: [scope] })]),
  );

  const scopedRows = current.filter(inScope);
  const skuTotalQty = skuTotalQtyOf(scopedRows);
  const dispoOf = createDispoResolver(current, fgDispo);
  const plantOfRow =(row: WeeklySnapshotRow) => skuSegmentOf(row.material_code, row.dispo, cmMapping).plant;

  const nodes: Flow3dNode[] = [];
  const edges: Flow3dEdge[] = [];
  const alerts: Flow3dAlert[] = [];

  // ── 미납 경고: 그 SKU 공장 건물 위에 세운다 ─────────────────────────────
  const backordersByPlant = new Map<WeeklyPlant, Flow3dAlert[]>();
  productSignals?.forEach((signal) => {
    if (!(signal.backorderQty > 0)) return;
    const dispo = dispoOf(signal.code);
    const { plant } = skuSegmentOf(signal.code, dispo, cmMapping);
    const alert = backorderAlertOf(signal, `plant:${plant}`);
    backordersByPlant.set(plant, [...(backordersByPlant.get(plant) || []), alert]);
    alerts.push(alert);
  });

  // ── 자재 ────────────────────────────────────────────────────────────
  const materialEntries = buildMaterialEntries(input.materialFacts, input.materialRequirements, input.usageWindowDays);
  const materialAcc = new Map<string, MaterialNodeAccumulator>();
  let unknownLeadTimeCount = 0;
  materialEntries.forEach((entry) => {
    const plant = plantOfWerks(entry.werks);
    const nodeId = `mat:${plant}:${entry.materialClass}`;
    const acc = materialAcc.get(nodeId) || createMaterialAccumulator();
    const alert = shortageAlertOf(entry, nodeId);
    accumulateMaterial(acc, entry, 1, alert);
    if (alert) alerts.push(alert);
    if (isUnknownLeadTimeJudged(entry)) unknownLeadTimeCount += 1;
    materialAcc.set(nodeId, acc);
  });

  let productStockValue = 0;
  let shippedValue = 0;
  let producedValue = 0;
  let materialStockValue = 0;

  FLOW3D_PLANT_ORDER.forEach((plant) => {
    const plantRows = scopedRows.filter((row) => plantOfRow(row) === plant);
    const plantFold = foldBoardRows(boardAll, (row) => row.plant === plant);
    const hasMaterial = [...materialAcc.keys()].some((id) => id.startsWith(`mat:${plant}:`));
    // 전주에만 재고가 있던 공장도 남긴다(당주 0 · 전주 대비 감소로 보여야 한다 — 노드가 사라지면 감소가 안 보인다)
    const hadPrevious = (plantFold.previousStockValue || 0) !== 0;
    if (!plantRows.length && plantFold.stockValue === 0 && !hadPrevious && !hasMaterial && !backordersByPlant.has(plant)) return;

    // 공장 건물 = 완제품 3그룹 합
    const plantSummary = summarizeProductRows(plantRows, skuTotalQty, productSignals);
    const plantCoverage = coverageDaysOf(plantFold.stockValue, plantSummary.dailyConsumptionValue);
    const plantBackorders = backordersByPlant.get(plant) || [];
    nodes.push({
      id: `plant:${plant}`,
      kind: 'PLANT',
      label: PLANT_LABEL[plant],
      plant,
      stockValue: plantFold.stockValue,
      previousStockValue: plantFold.previousStockValue,
      unpricedItemCount: plantSummary.unpricedItemCount,
      coverageDays: plantCoverage,
      ...judgeNodeHealth({
        ...severityCounts(plantBackorders),
        alertLabel: '미납',
        stockValue: plantFold.stockValue,
        coverageDays: plantCoverage,
        unpricedItemCount: plantSummary.unpricedItemCount,
        signalsAvailable: !!productSignals,
      }),
      topItems: plantSummary.topItems,
    });
    productStockValue += plantFold.stockValue;

    // 창고 그룹 3개 — 합 = 공장 건물
    FLOW3D_SCOPES.forEach((scope) => {
      const board = boardByScope.get(scope)!;
      const fold = foldBoardRows(board, (row) => row.plant === plant);
      const rows = plantRows.filter((row) => row.storage_scope === scope);
      const summary = summarizeProductRows(rows, skuTotalQty, productSignals);
      const coverage = coverageDaysOf(fold.stockValue, summary.dailyConsumptionValue);
      const storageId = `storage:${plant}:${scope}`;
      nodes.push({
        id: storageId,
        kind: 'STORAGE',
        label: `${plant} ${WEEKLY_STORAGE_SCOPE_LABELS[scope]}`,
        plant,
        storageScope: scope,
        stockValue: fold.stockValue,
        previousStockValue: fold.previousStockValue,
        unpricedItemCount: summary.unpricedItemCount,
        coverageDays: coverage,
        ...judgeNodeHealth({
          highCount: 0,
          mediumCount: 0,
          stockValue: fold.stockValue,
          coverageDays: coverage,
          unpricedItemCount: summary.unpricedItemCount,
          signalsAvailable: !!productSignals,
        }),
        topItems: summary.topItems,
      });
      if (fold.producedValue !== 0) {
        edges.push({
          id: `produce:${plant}:${scope}`,
          kind: 'PRODUCE',
          from: `plant:${plant}`,
          to: storageId,
          value: fold.producedValue,
          periodLabel,
        });
      }
      if (fold.shippedValue !== 0) {
        edges.push({
          id: `ship:${plant}:${scope}`,
          kind: 'SHIP',
          from: storageId,
          to: `ship:${plant}`,
          value: fold.shippedValue,
          periodLabel,
        });
      }
      shippedValue += fold.shippedValue;
      producedValue += fold.producedValue;
    });

    // 출하 — 재고가 아니라 흐름의 끝이라 stockValue 는 0, 크기는 SHIP 엣지가 정한다
    nodes.push({
      id: `ship:${plant}`,
      kind: 'SHIPMENT',
      label: `${plant} 출하`,
      plant,
      stockValue: 0,
      previousStockValue: null,
      unpricedItemCount: 0,
      coverageDays: null,
      health: 'NORMAL',
      topItems: shipmentTopItems(plantRows),
    });

    // 자재 단계 — 원·부·포장재는 /materials 금액, 반제품·자사소재는 원천 없음(UNKNOWN)
    FLOW3D_MATERIAL_CLASSES.forEach((materialClass) => {
      const nodeId = `mat:${plant}:${materialClass}`;
      const acc = materialAcc.get(nodeId);
      const node = materialNodeOf(nodeId, `${plant} ${materialClass}`, plant, materialClass, acc);
      nodes.push(node);
      materialStockValue += node.stockValue;
      const weeklyConsumption = (acc?.dailyConsumptionValue || 0) * 7;
      if (FLOW3D_PRICED_MATERIAL_CLASSES.includes(materialClass) && weeklyConsumption > 0) {
        edges.push({
          id: `consume:${plant}:${materialClass}`,
          kind: 'CONSUME',
          from: nodeId,
          to: `plant:${plant}`,
          value: weeklyConsumption,
          periodLabel: materialPeriodLabel(),
        });
      }
    });
  });

  return {
    view: 'PLANT_MAP',
    weekEnd,
    capturedAt,
    latestPriceMonth: input.latestPriceMonth,
    nodes,
    edges,
    alerts: capAlertsPerNode(alerts),
    totals: { productStockValue, materialStockValue, shippedValue, producedValue },
    criteria: buildFlow3dCriteria({
      backorderWindowLabel: input.backorderWindowLabel,
      unknownLeadTimeCount,
      exclusion: shortageExclusionOf(materialEntries),
      notes: input.notes,
    }),
  };
}
