/**
 * 재고 흐름 3D 탭(`/flow-3d`) 데이터 계약.
 *
 * 데이터 계층(lib/flow3d, actions/flow3d-actions.ts)과 장면 계층(components/flow3d)이
 * **이 파일만 보고** 따로 만들어진다. 필드를 바꿀 때는 양쪽을 함께 고친다.
 *
 * 원칙: 이 탭은 새 기준을 만들지 않는다. 금액·판정은 전부 기존 화면(/weekly·/materials·/stock·/delivery)과
 * 같은 함수에서 나오고, 장면은 그 숫자를 3D 로 다시 보여줄 뿐이다. 3D 는 길잡이이고 숫자의 원본은 HTML 오버레이다.
 */

import type { WeeklyCategory, WeeklyCm, WeeklyPlant, WeeklyStorageScope } from '@/lib/weekly/classification';

/** 금액 단위는 전부 원(KRW). 화면에서만 억 원으로 바꾼다. */
export type Won = number;

/** 장면 노드의 종류. 장면은 이것으로 메시(GLB)를 고른다. */
export type Flow3dNodeKind =
  | 'PLANT' // 공장 건물 (K1·K2·K3·기타)
  | 'STORAGE' // 창고 그룹 (플랜트 / 물류 FBH / 기타창고)
  | 'MATERIAL_STAGE' // 자재 단계 (원재료·부재료·포장재·반제품·자사소재)
  | 'PRODUCT_STAGE' // 완제품 재고
  | 'SHIPMENT'; // 출하(납품출고)

/** 노드 색상 판정. 장면은 이 값으로만 색을 정한다(장면에서 따로 임계값을 판단하지 않는다). */
export type Flow3dHealth = 'NORMAL' | 'SLOW' | 'RISK' | 'UNKNOWN';

/** 자재 단계. 자재코드 앞자리 1~5 (lib/bom/explosion-sql.ts MATERIAL_CLASS_LABEL 과 같은 기준) */
export type Flow3dMaterialClass = '원재료' | '부재료' | '포장재' | '반제품' | '자사소재';

export interface Flow3dNode {
  /** 장면 안에서 유일. 예: 'plant:K1', 'storage:K1:PLANT', 'mat:CM1:원재료', 'fg:CM1', 'ship:CM1' */
  id: string;
  kind: Flow3dNodeKind;
  label: string;
  /** 소속 공장. 공장 노드·창고 노드·자재/제품 노드 모두 채운다(없으면 '기타') */
  plant: WeeklyPlant;
  storageScope?: WeeklyStorageScope;
  materialClass?: Flow3dMaterialClass;
  /** 이 노드의 재고금액. 더미 높이·노드 크기의 원천 */
  stockValue: Won;
  /** 전주 재고금액. 없으면 null (전주 미적재·자재처럼 주간 이력이 없는 경우) */
  previousStockValue: Won | null;
  /** 단가가 없어 금액에 못 넣은 품목 수. 0 이 아니면 오버레이에 「단가없음 N품목」 */
  unpricedItemCount: number;
  /** 재고 ÷ 일평균 소진(ADS). 소진 0 이면 null */
  coverageDays: number | null;
  health: Flow3dHealth;
  /** 판정 사유 한 줄 (health 가 NORMAL 이 아니면 필수) */
  healthReason?: string;
  /** 노드를 눌렀을 때 우측 패널 Top 10 */
  topItems: Flow3dTopItem[];
}

export interface Flow3dTopItem {
  code: string;
  name: string;
  value: Won;
  qty: number;
  unit: string;
  coverageDays: number | null;
  /** 단가 기준월. 최신 마감월이 아니면 화면이 그 사실을 드러낸다 */
  priceMonth: string | null;
}

/** 흐름(입자) 종류 */
export type Flow3dEdgeKind =
  | 'CONSUME' // 자재 → 공장 (생산투입 MB51 261-262)
  | 'PRODUCE' // 공장 → 완제품 재고 (생산입고 MB51 101-102)
  | 'TRANSFER' // 창고 그룹 간 이동 (플랜트 → 물류). 데이터가 없으면 만들지 않는다
  | 'SHIP'; // 재고 → 출하 (납품출고)

export interface Flow3dEdge {
  id: string;
  kind: Flow3dEdgeKind;
  from: string;
  to: string;
  /** 기간 내 흐름 금액. 입자 굵기·밀도의 원천 */
  value: Won;
  /** 기간 라벨. 예: '2026-11-16~11-22 (주간)', '최근 4주' */
  periodLabel: string;
}

/** 결품·문제 경고. 장면은 해당 노드 위에 빨간 기둥을 세우고 우측 리스트에 나열한다 */
export type Flow3dAlertKind =
  | 'BACKORDER' // 완제품 미납 (/delivery 와 같은 기준)
  | 'MATERIAL_SHORTAGE'; // 자재 소요 대비 부족 위험

export interface Flow3dAlert {
  id: string;
  kind: Flow3dAlertKind;
  /** 경고를 세울 노드 id */
  nodeId: string;
  code: string;
  name: string;
  /** 부족·미납 수량과 단위 (서로 다른 자재 수량은 합산하지 않는다) */
  qty: number;
  unit: string;
  /** 금액 환산이 가능할 때만. 단가 없으면 null */
  value: Won | null;
  /** 판정 근거 한 줄. 예: '소요 30일분 < 재고 12일분, 미입고 PO 없음' */
  reason: string;
  severity: 'HIGH' | 'MEDIUM';
}

/** 판정 기준 문구 — 화면에 그대로 노출한다(CLAUDE.md: 판정 기준은 숨기지 않는다) */
export interface Flow3dCriteria {
  /** 예: { label: '부족 위험', text: '...' } */
  items: { label: string; text: string }[];
}

/** 뷰 A 「공장 적치·출고 맵」 */
export interface Flow3dPlantMap {
  view: 'PLANT_MAP';
  /** 기준 주차(일요일, YYYY-MM-DD). /weekly 와 같은 주차 */
  weekEnd: string;
  /** 스냅샷 적재 시각 (ISO). 오버레이 제목 옆에 노출 */
  capturedAt: string | null;
  /**
   * 원가팀 단가의 최신 마감월(YYYYMM). topItems.priceMonth 가 이것과 다르면 「과거월 단가」로 표시한다.
   * 화면이 Top 10 안에서 최댓값을 최신으로 추정하면 안 된다(전부 과거월이면 과거월이 최신처럼 보인다). 모르면 null
   */
  latestPriceMonth: string | null;
  nodes: Flow3dNode[];
  edges: Flow3dEdge[];
  alerts: Flow3dAlert[];
  /** 검산용 합계 — verify:flow3d 가 /weekly 합계와 대조한다 */
  totals: {
    productStockValue: Won;
    materialStockValue: Won;
    shippedValue: Won;
    producedValue: Won;
  };
  criteria: Flow3dCriteria;
}

/** 뷰 B 에서 고를 수 있는 CM. /weekly 팀별 축과 같은 값이다(상품·미분류는 생산 CM 이 아니라 제외) */
export type Flow3dCm = Extract<WeeklyCm, 'CM1' | 'CM2' | 'CM3'>;
export const FLOW3D_CMS: Flow3dCm[] = ['CM1', 'CM2', 'CM3'];

/** 뷰 B 「CM 흐름·결품 관제」 — CM 하나를 골라 본다(기본 CM1) */
export interface Flow3dCmFlow {
  view: 'CM_FLOW';
  cm: Flow3dCm;
  /** 이 CM 에 들어가는 카테고리 (CM1 = 냉동, CM2 = HMI·즉석밥, CM3 = 라면) */
  categories: WeeklyCategory[];
  /** 이 CM 이 걸친 공장 (CM2 는 K1·K2 를 걸친다). 노드 plant 는 재고 최대 공장 */
  plants: WeeklyPlant[];
  weekEnd: string;
  capturedAt: string | null;
  /** Flow3dPlantMap.latestPriceMonth 와 같은 값 */
  latestPriceMonth: string | null;
  /** 원재료·부재료·포장재·반제품·자사소재 → 완제품 → 출하 순서로 단계 노드 */
  nodes: Flow3dNode[];
  edges: Flow3dEdge[];
  alerts: Flow3dAlert[];
  totals: {
    productStockValue: Won; // = /weekly 팀별 해당 CM 행들의 재고금액 합
    materialStockValue: Won;
    shippedValue: Won;
    /**
     * 미납 **품목(SKU) 수**. /delivery 의 「총 미납 주문 건수」(주문행 수)와 단위가 다르다 — 화면은 「N품목」으로 쓴다.
     * null = 납품 원천 조회 실패(0 건과 구분한다. 0 으로 두면 「미납 없음」으로 읽힌다)
     */
    backorderCount: number | null;
    /** 미납 주문행 수 — /delivery 「총 미납 주문 건수」와 같은 단위. 원천 실패면 null */
    backorderLineCount: number | null;
    /** 자재 부족 위험 품목×플랜트 수. 원천 실패면 null */
    shortageCount: number | null;
  };
  criteria: Flow3dCriteria;
}

/**
 * 액션 `getFlow3dPayload(weekEnd?: string, cm: Flow3dCm = 'CM1')` 의 반환값.
 * cmFlow 는 요청한 CM 하나만 싣는다(셋을 다 실으면 크기·BOM 마트 조회가 3배). CM 을 바꾸면 화면이 액션을 다시 부른다.
 */
export interface Flow3dPayload {
  plantMap: Flow3dPlantMap;
  cmFlow: Flow3dCmFlow;
  /** 선택 가능한 주차 목록(최신 마감 주차가 기본) */
  weeks: string[];
  generatedAt: string;
}
