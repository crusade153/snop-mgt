/**
 * 뷰 B 「CM 흐름·결품 관제」 — I/O 없는 순수 함수
 *
 * CM 은 `/weekly` 팀별 표의 CM(CM1·CM2·CM3, 계약 `FLOW3D_CMS`)과 같은 축이다. 빌더는 CM 을 인자로 받는다(`buildCmFlowFor`).
 * 액션은 요청한 CM 하나만 만든다(캐시 키에 CM 포함).
 *
 * - CM 완제품 = `/weekly` 팀별 그 CM 행과 같은 판정(`resolveCm`). 금액은 `buildWeeklyBoard` 의 그 CM 행을 그대로 쓴다
 *   → 그 행과 원 단위 일치(verify:flow3d [4]). 창고 범위는 뷰 A 와 같은 3그룹이다.
 * - CM 의 자재 = BOM 마트(`snop_bom_leaf`)에서 그 CM 완제품이 쓰는 자재. 공용 자재는 `allocateMaterials`
 *   (lib/material/allocation.ts) 로 지분만큼만 싣는다 — CM 을 담당자 하나로 놓고 귀속 엔진을 그대로 돌린다.
 *   지분 = 최근 3개월 Σ(완제품 생산입고 × 1개당 BOM 소요량) 중 그 CM 완제품 몫(소요가 0 이면 쓰는 완제품 수 비율).
 *   엔진이 지분합 = 1 을 유지한다(verify:flow3d [5]).
 */

import { allocateMaterials } from '@/lib/material/allocation';
import { MATERIAL_CATEGORY_OVERRIDES } from '@/lib/weekly/category-overrides';
import { buildWeeklyBoard } from '@/lib/weekly/board';
import {
  cmOfCategory,
  WEEKLY_CATEGORY_ORDER,
  type WeeklyCategory,
  type WeeklyCm,
  type WeeklyPlant,
} from '@/lib/weekly/classification';
import type {
  BomLeafRow,
  MaterialFact,
  MaterialInsight,
  MaterialRequirementRow,
  ProductOwner,
  ProductUsage,
} from '@/types/material';
import {
  FLOW3D_CMS,
  type Flow3dAlert,
  type Flow3dCm,
  type Flow3dCmFlow,
  type Flow3dCriteria,
  type Flow3dEdge,
  type Flow3dNode,
} from '@/types/flow3d';
import {
  buildFlow3dCriteria,
  coverageDaysOf,
  FLOW3D_MATERIAL_CLASSES,
  FLOW3D_PLANT_ORDER,
  FLOW3D_PRICED_MATERIAL_CLASSES,
  FLOW3D_USAGE_MONTHS,
  isUnknownLeadTimeJudged,
  judgeNodeHealth,
  materialKeyOf,
  severityCounts,
  shortageExclusionOf,
} from '@/lib/flow3d/common';
import {
  accumulateMaterial,
  backorderAlertOf,
  buildMaterialEntries,
  capAlertsPerNode,
  createMaterialAccumulator,
  FLOW3D_SCOPES,
  foldBoardRows,
  inScope,
  materialNodeOf,
  materialPeriodLabel,
  shipmentTopItems,
  shortageAlertOf,
  skuSegmentOf,
  skuTotalQtyOf,
  createDispoResolver,
  summarizeProductRows,
  weeklyPeriodLabel,
  type Flow3dMaterialEntry,
  type Flow3dWeekInput,
  type MaterialNodeAccumulator,
} from '@/lib/flow3d/plant-map';

/** 기본 CM. 뷰 B 로 펼 수 있는 CM 은 계약의 `FLOW3D_CMS`(생산 CM — 상품·미분류는 BOM 이 없어 자재 흐름을 못 만든다) */
export const FLOW3D_CM: Flow3dCm = 'CM1';

/** 요청값 검증 — 계약 목록 밖의 값(상품·미분류·임의 문자열)은 기본 CM1 로 떨어뜨린다 */
export function normalizeFlow3dCm(value: unknown): Flow3dCm {
  return FLOW3D_CMS.includes(value as Flow3dCm) ? (value as Flow3dCm) : FLOW3D_CM;
}

/** 그 CM 에 들어가는 카테고리 — `cmOfCategory` 를 거꾸로 읽는다(CM1=냉동, CM2=HMI·즉석밥, CM3=라면) */
export function categoriesOfCm(cm: Flow3dCm): WeeklyCategory[] {
  return WEEKLY_CATEGORY_ORDER.filter((category) => cmOfCategory(category) === cm);
}

const OTHER_GROUP = 'FLOW3D_OTHER';
const ownerIdOf = (cm: WeeklyCm) => `FLOW3D_${cm}`;

/* ------------------------------------------------------------------ */
/* CM 완제품 판정                                                       */
/* ------------------------------------------------------------------ */

/**
 * 완제품 코드 → CM. 스냅샷에 행이 있으면 그 행의 dispo(null 포함, /weekly classifyRow 와 같은 입력),
 * 없으면 DISPO 마스터 — 판정 함수는 /weekly 와 같다(`skuSegmentOf` = categoryOfMaterial + resolveCm).
 */
export function createCmResolver(input: Pick<Flow3dWeekInput, 'current' | 'cmMapping' | 'fgDispo'>) {
  const dispoOf = createDispoResolver(input.current, input.fgDispo);
  return (code: string): WeeklyCm => skuSegmentOf(code, dispoOf(code), input.cmMapping).cm;
}

/**
 * 그 CM 의 완제품 후보 = 스냅샷 SKU ∪ DISPO 마스터 ∪ 최근 3개월 생산 SKU ∪ 임시 카테고리표 ∪ snop_cm_mapping 코드.
 *
 * BOM 귀속은 이번 주 재고·흐름이 없는 완제품(최근 3개월에만 생산)도 세야 지분이 치우치지 않는다. 마스터에 DISPO 가 없어
 * 임시 카테고리표·CM 매핑으로만 CM 이 정해지는 SKU 도 빠지면 안 된다(교차 검토 지적). 후보는 넓히되 판정은 같은 함수 하나.
 * 완제품·상품 대역(50000000~69999999)만 받는다.
 */
export function cmRootsOf(
  input: Pick<Flow3dWeekInput, 'current' | 'cmMapping' | 'fgDispo'>,
  cm: Flow3dCm,
  productionCodes: string[],
): string[] {
  const cmOf = createCmResolver(input);
  const candidates = new Set<string>([
    ...input.current.map((row) => row.material_code),
    ...input.fgDispo.keys(),
    ...productionCodes,
    ...Object.keys(MATERIAL_CATEGORY_OVERRIDES),
    ...input.cmMapping.keys(),
  ]);
  return [...candidates].filter((code) => /^[56]\d{7}$/.test(code) && cmOf(code) === cm).sort();
}

/* ------------------------------------------------------------------ */
/* CM 자재 귀속                                                         */
/* ------------------------------------------------------------------ */

export interface CmAllocationInput {
  cm: Flow3dCm;
  /** 그 CM 완제품의 리프 + 그 자재를 쓰는 다른 완제품의 리프(지분 분모). 넘치는 행은 걸러진다 */
  leaves: BomLeafRow[];
  /** 완제품 × 공장 최근 3개월 생산입고(MB51 101-102, `getProductUsage(3)`) */
  production: ProductUsage[];
  isCmRoot: (rootMatnr: string) => boolean;
  facts: MaterialFact[];
}

export interface CmMaterialShare {
  key: string;
  insight: MaterialInsight;
  /** 그 CM 지분 0~1 */
  share: number;
  allocatedValue: number;
  allocatedQty: number;
}

export interface CmAllocationResult {
  cm: Flow3dCm;
  /** 그 CM 이 실제로 쓰는(지분 > 0) 자재 */
  materials: CmMaterialShare[];
  /** 귀속 엔진의 전체 결과 — verify 가 지분합 = 1 을 확인한다 */
  insights: MaterialInsight[];
}

/** 리프 소요량을 셀 수 있는 행인지. `requirement-sql.ts` 의 requirement_N 조건과 같다 */
function isCountableLeaf(leaf: BomLeafRow) {
  return leaf.qtyPerFg > 0 && !leaf.hasFixedQty && !leaf.hasBadQty && !leaf.suspectLotBasis && !leaf.uomMismatch;
}

/**
 * BOM 리프 × 생산실적 → 「그 CM / 그 밖」 두 그룹의 소요량 행 → `allocateMaterials`.
 *
 * 귀속 엔진은 제품계층(rootFamily)으로 담당자를 찾으므로, 그룹 이름을 rootFamily 자리에 넣고
 * 「FAMILY=<CM> → 담당자 <CM>」 매핑 하나만 준다. 그 밖 그룹은 담당 미지정으로 떨어져 나머지 지분을 갖는다.
 * 지분 공식·0 지분 제외·소요 0 일 때 완제품 수 비율 폴백은 전부 엔진의 것을 그대로 쓴다.
 */
export function allocateCmMaterials(input: CmAllocationInput): CmAllocationResult {
  const usageMonths = FLOW3D_USAGE_MONTHS;
  const ownerId = ownerIdOf(input.cm);
  const prodByRootPlant = new Map<string, number>();
  const prodByRoot = new Map<string, number>();
  input.production.forEach((row) => {
    const key = `${row.matnr}|${row.werks}`;
    prodByRootPlant.set(key, (prodByRootPlant.get(key) || 0) + row.actualQty);
    prodByRoot.set(row.matnr, (prodByRoot.get(row.matnr) || 0) + row.actualQty);
  });

  // 그 CM 완제품이 쓰는 자재×공장
  const cmKeys = new Set(
    input.leaves.filter((leaf) => input.isCmRoot(leaf.rootMatnr)).map((leaf) => materialKeyOf(leaf.werks, leaf.materialCode)),
  );

  type Group = { row: MaterialRequirementRow; roots: Set<string>; active: Set<string> };
  const groups = new Map<string, Group>();
  const seenLeaf = new Set<string>();
  input.leaves.forEach((leaf) => {
    const key = materialKeyOf(leaf.werks, leaf.materialCode);
    if (!cmKeys.has(key)) return;
    // getBomLeafByRoots 와 getBomLeafByMaterials 결과를 합쳐 받으므로 같은 리프가 두 번 올 수 있다
    const leafId = `${leaf.rootMatnr}|${key}`;
    if (seenLeaf.has(leafId)) return;
    seenLeaf.add(leafId);

    const group = input.isCmRoot(leaf.rootMatnr) ? input.cm : OTHER_GROUP;
    const groupKey = `${key}|${group}`;
    let entry = groups.get(groupKey);
    if (!entry) {
      entry = {
        row: {
          materialCode: leaf.materialCode,
          werks: leaf.werks,
          materialName: leaf.materialName,
          materialClass: leaf.materialClass || leaf.materialCode.slice(0, 1),
          bomUom: leaf.bomUom,
          baseUom: leaf.baseUom,
          rootBrand: '',
          rootCategory: '',
          rootFamily: group,
          requirementsByMonths: Array<number>(13).fill(0),
          productCount: 0,
          activeProductCountsByMonths: Array<number>(13).fill(0),
          maxQtyPerFg: 0,
          hasFixedQty: false,
          hasBadQty: false,
          suspectLotBasis: false,
          uomMismatch: false,
        },
        roots: new Set(),
        active: new Set(),
      };
      groups.set(groupKey, entry);
    }
    const production = prodByRootPlant.get(`${leaf.rootMatnr}|${leaf.werks}`) || 0;
    if (isCountableLeaf(leaf)) entry.row.requirementsByMonths[usageMonths] += leaf.qtyPerFg * production;
    entry.roots.add(leaf.rootMatnr);
    if ((prodByRoot.get(leaf.rootMatnr) || 0) > 0) entry.active.add(leaf.rootMatnr);
    entry.row.maxQtyPerFg = Math.max(entry.row.maxQtyPerFg, leaf.qtyPerFg);
    entry.row.hasFixedQty ||= leaf.hasFixedQty;
    entry.row.hasBadQty ||= leaf.hasBadQty;
    entry.row.suspectLotBasis ||= leaf.suspectLotBasis;
    entry.row.uomMismatch ||= leaf.uomMismatch;
  });

  const requirements = [...groups.values()].map(({ row, roots, active }) => {
    row.productCount = roots.size;
    row.activeProductCountsByMonths[usageMonths] = active.size;
    return row;
  });

  const owners: ProductOwner[] = [
    {
      id: ownerId,
      scopeType: 'FAMILY',
      scopeKey: input.cm,
      ownerId,
      ownerName: input.cm,
      ownerTeam: null,
      role: 'PRIMARY',
    },
  ];
  const facts = input.facts.filter((fact) => cmKeys.has(materialKeyOf(fact.werks, fact.materialCode)));
  const { insights } = allocateMaterials({
    requirements,
    facts,
    owners,
    thresholds: { usageLookbackMonths: usageMonths },
  });

  const materials = insights
    .map((insight) => {
      const owner = insight.owners.find((share) => share.ownerId === ownerId);
      return {
        key: materialKeyOf(insight.werks, insight.materialCode),
        insight,
        share: owner?.share || 0,
        allocatedValue: owner?.allocatedValue || 0,
        allocatedQty: owner?.allocatedQty || 0,
      };
    })
    .filter((material) => material.share > 0);

  return { cm: input.cm, materials, insights };
}

/** 지분합 검산용 — 엔진 결과 한 건의 지분합 (그 CM + 담당 미지정) */
export function shareSumOf(insight: MaterialInsight) {
  return insight.owners.reduce((sum, owner) => sum + owner.share, 0);
}

/* ------------------------------------------------------------------ */
/* 뷰 B 빌더                                                            */
/* ------------------------------------------------------------------ */

export interface BuildCmFlowInput extends Flow3dWeekInput {
  allocation: CmAllocationResult;
}

/** 노드 plant 는 하나만 담을 수 있다 — CM 이 공장을 걸치면(CM2 = K1 HMI + K2 즉석밥) 재고가 가장 큰 공장 */
function primaryPlantOf(rows: { plant: WeeklyPlant; stockValue: number }[], fallback: WeeklyPlant): WeeklyPlant {
  const byPlant = new Map<WeeklyPlant, number>();
  rows.forEach((row) => byPlant.set(row.plant, (byPlant.get(row.plant) || 0) + row.stockValue));
  return [...byPlant.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || fallback;
}

export function buildCmFlowFor(input: BuildCmFlowInput): Flow3dCmFlow {
  const { weekEnd, capturedAt, current, previous, cmMapping, productSignals, allocation } = input;
  const cm = allocation.cm;
  const periodLabel = weeklyPeriodLabel(weekEnd);
  const cmOf = createCmResolver(input);

  // ── 완제품: /weekly 팀별 그 CM 행 그대로 ─────────────────────────────
  const board = buildWeeklyBoard({ current, previous, cmMapping, scopes: FLOW3D_SCOPES });
  const cmBoardRows = board.rows.filter((row) => row.cm === cm);
  const fold = foldBoardRows(board, (row) => row.cm === cm);
  const scopedRows = current.filter(inScope);
  // 행 단위로 그 행의 dispo 로 판정한다 — buildWeeklyBoard(classifyRow) 와 같은 입력이라 금액 행과 Top 10·소진일 모수가 같다
  // (창고 행마다 dispo 가 null/값으로 섞인 SKU 가 있어 코드 단위 판정과 갈릴 수 있다 — 실측 61품목)
  const cmRows = scopedRows.filter((row) => skuSegmentOf(row.material_code, row.dispo, cmMapping).cm === cm);
  const summary = summarizeProductRows(cmRows, skuTotalQtyOf(scopedRows), productSignals);
  const fgCoverage = coverageDaysOf(fold.stockValue, summary.dailyConsumptionValue);
  const plant = primaryPlantOf(cmBoardRows, '기타');
  // 계약 plants = 그 CM 의 재고가 있는 공장, K1→K2→K3→기타 순
  const plants = FLOW3D_PLANT_ORDER.filter((candidate) =>
    cmBoardRows.some((row) => row.plant === candidate && row.stockValue !== 0),
  );

  const alerts: Flow3dAlert[] = [];
  const backorders: Flow3dAlert[] = [];
  let backorderLineCount = 0;
  productSignals?.forEach((signal) => {
    if (!(signal.backorderQty > 0) || cmOf(signal.code) !== cm) return;
    backorders.push(backorderAlertOf(signal, `fg:${cm}`));
    // /delivery 「총 미납 주문 건수」와 같은 단위 = 미납 주문행(unfulfilledOrders) 수
    backorderLineCount += signal.backorderOrderCount;
  });
  alerts.push(...backorders);

  // ── 자재: 그 CM 지분만큼 ─────────────────────────────────────────────
  const entries = new Map(
    buildMaterialEntries(input.materialFacts, input.materialRequirements, input.usageWindowDays).map((entry) => [entry.key, entry]),
  );
  const materialAcc = new Map<string, MaterialNodeAccumulator>();
  const cmEntries: Flow3dMaterialEntry[] = [];
  let shortageCount = 0;
  let unknownLeadTimeCount = 0;
  allocation.materials.forEach((material) => {
    const entry = entries.get(material.key);
    if (!entry) return; // 재고·발주·소요가 전혀 없는 자재 — 금액도 경고도 없다
    cmEntries.push(entry);
    const nodeId = `mat:${cm}:${entry.materialClass}`;
    const acc = materialAcc.get(nodeId) || createMaterialAccumulator();
    const alert = shortageAlertOf(entry, nodeId, ` · ${cm} 지분 ${(material.share * 100).toFixed(0)}%`);
    accumulateMaterial(acc, entry, material.share, alert);
    if (alert) {
      alerts.push(alert);
      shortageCount += 1;
    }
    if (isUnknownLeadTimeJudged(entry)) unknownLeadTimeCount += 1;
    materialAcc.set(nodeId, acc);
  });

  const nodes: Flow3dNode[] = [];
  const edges: Flow3dEdge[] = [];
  let materialStockValue = 0;

  FLOW3D_MATERIAL_CLASSES.forEach((materialClass) => {
    const nodeId = `mat:${cm}:${materialClass}`;
    const acc = materialAcc.get(nodeId);
    const node = materialNodeOf(nodeId, `${cm} ${materialClass}`, plant, materialClass, acc);
    nodes.push(node);
    materialStockValue += node.stockValue;
    const weeklyConsumption = (acc?.dailyConsumptionValue || 0) * 7;
    if (FLOW3D_PRICED_MATERIAL_CLASSES.includes(materialClass) && weeklyConsumption > 0) {
      edges.push({
        id: `consume:${cm}:${materialClass}`,
        kind: 'CONSUME',
        from: nodeId,
        to: `fg:${cm}`,
        value: weeklyConsumption,
        periodLabel: materialPeriodLabel(),
      });
    }
  });

  nodes.push({
    id: `fg:${cm}`,
    kind: 'PRODUCT_STAGE',
    label: `${cm} 완제품`,
    plant,
    stockValue: fold.stockValue,
    previousStockValue: fold.previousStockValue,
    unpricedItemCount: summary.unpricedItemCount,
    coverageDays: fgCoverage,
    ...judgeNodeHealth({
      ...severityCounts(backorders),
      alertLabel: '미납',
      stockValue: fold.stockValue,
      coverageDays: fgCoverage,
      unpricedItemCount: summary.unpricedItemCount,
      signalsAvailable: !!productSignals,
    }),
    topItems: summary.topItems,
  });

  nodes.push({
    id: `ship:${cm}`,
    kind: 'SHIPMENT',
    label: `${cm} 출하`,
    plant,
    stockValue: 0,
    previousStockValue: null,
    unpricedItemCount: 0,
    coverageDays: null,
    health: 'NORMAL',
    topItems: shipmentTopItems(cmRows),
  });

  if (fold.shippedValue !== 0) {
    edges.push({
      id: `ship:${cm}`,
      kind: 'SHIP',
      from: `fg:${cm}`,
      to: `ship:${cm}`,
      value: fold.shippedValue,
      periodLabel,
    });
  }

  const categories = categoriesOfCm(cm);
  const scopeItems: Flow3dCriteria['items'] = [
    {
      label: `${cm} 범위`,
      text:
        `${cm} 완제품 = /weekly 팀별 ${cm} 행과 같은 판정(DISPO 카테고리 기본값 + snop_cm_mapping). ` +
        `재고금액은 그 행(3그룹)의 합과 원 단위로 같다. 카테고리 ${categories.join('·') || '-'} · 공장 ${plants.join('·') || '-'}` +
        (plants.length > 1 ? ` (노드 공장 표기는 재고가 가장 큰 ${plant})` : '') +
        '.',
    },
    {
      label: `${cm} 자재 지분`,
      text:
        `${cm} 자재 = BOM 마트(snop_bom_leaf)에서 ${cm} 완제품이 쓰는 원·부·포장재. 공용 자재는 /materials 귀속 엔진(allocateMaterials)으로 ` +
        `최근 ${FLOW3D_USAGE_MONTHS}개월 Σ(완제품 생산입고 MB51 101-102 × 1개당 BOM 소요량) 중 ${cm} 몫만큼만 싣는다` +
        '(소요가 0 이면 쓰는 완제품 수 비율). 부족 위험 수량은 지분이 아니라 자재 전체 기준이다.',
    },
  ];

  return {
    view: 'CM_FLOW',
    cm,
    categories,
    plants,
    weekEnd,
    capturedAt,
    latestPriceMonth: input.latestPriceMonth,
    nodes,
    edges,
    alerts: capAlertsPerNode(alerts),
    totals: {
      productStockValue: fold.stockValue,
      materialStockValue,
      shippedValue: fold.shippedValue,
      // 납품 원천 실패면 null — 0 으로 두면 「미납 없음」으로 읽힌다
      backorderCount: productSignals ? backorders.length : null,
      backorderLineCount: productSignals ? backorderLineCount : null,
      shortageCount,
    },
    criteria: buildFlow3dCriteria(
      {
        backorderWindowLabel: input.backorderWindowLabel,
        unknownLeadTimeCount,
        exclusion: shortageExclusionOf(cmEntries),
        notes: input.notes,
      },
      scopeItems,
    ),
  };
}

/** 계약 이름 그대로의 별칭 — 요청한 CM 하나의 뷰 */
export const buildCmFlow = buildCmFlowFor;
