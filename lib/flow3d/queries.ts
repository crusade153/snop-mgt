/**
 * 재고 흐름 3D 탭 전용 SQL·행 변환 — I/O 없는 순수 함수
 *
 * ⚠️ `lib/material/queries.ts` 를 고치지 않고 여기 따로 둔다. 그쪽은 /materials 화면 기준이고,
 *    재고 행(MM_MARD)을 축으로 실소진·발주를 붙이기 때문에 **재고가 0 인 자재가 통째로 빠진다**.
 *    부족 판정에서는 바로 그 자재(다 써서 재고 0, 실소진은 큰 자재)가 가장 급하다 —
 *    교차 검토 실측: 241 자재×플랜트, 예 30003493/1023 실소진 671,091EA·재고 0 이 경고 밖에 있었다.
 *    그래서 여기서는 키를 「재고 키 ∪ 유효 미입고 PO 키 ∪ 양수 실소진 키」 합집합으로 잡고 마스터를 붙인다.
 *    재고·단가·실소진·PO 계산식 자체는 /materials 와 같다(재고 키의 금액은 원 단위로 같다 — verify:flow3d [5]).
 */

import type { MaterialFact } from '@/types/material';

const DATASET = 'harimfood-361004.harim_sap_bi';

/** 다루는 자재 대역 — /materials(`MATERIAL_CLASSES`)와 같은 1=원재료 2=부재료 3=포장재 */
const CLASS_IN = "'1', '2', '3'";

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const raw = typeof value === 'object' && value !== null && 'value' in value ? (value as { value: unknown }).value : value;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * 자재 × 플랜트 사실 — 부족 판정·자재 노드 공용.
 *
 * 파라미터: @fromDate·@toDate(STRING yyyyMMdd, 실소진 집계 구간 = 최근 3개월),
 *           @recentFrom·@recentTo(STRING yyyyMMdd, 최근 14일 실소진 = 14일 전 ~ 어제 — 재고 0 자재의 판정 대상 필터),
 *           @todayInt·@overdueCutoff(INT64 yyyyMMdd, 미입고 PO 경과 판정 — /materials 와 같다)
 *
 *  - 재고: MM_MARD 가용(LABST)·품질(INSME)·보류(SPEME). /materials 와 같은 식
 *  - 실소진: MM_MB51 261 투입 − 262 취소, 음수는 0 (/materials ACTUAL_USAGE_3 과 같은 식·같은 구간)
 *  - 미입고 PO: MM_ZMMR0020 을 **EBELN+EBELP 로 먼저 접은 뒤**(입고문서마다 반복 — 3.44배 부풀림 방지)
 *    잔량 > 0 이고 납기 30일 초과 경과가 아닌 건 (/materials buildOpenPoQuery 와 같은 식)
 *  - 마스터: MM_ZMMR1140 단위·이동평균가(VERPR)·리드타임(PLIFZ). WERKS 가 INT64 라 CAST 한다
 */
export function buildFlow3dMaterialQuery(): string {
  return `
    WITH stock AS (
      SELECT WERKS, MATNR, ANY_VALUE(MATNR_T) AS MATNR_T,
        SUM(IFNULL(LABST, 0)) AS ON_HAND,
        SUM(IFNULL(INSME, 0)) AS QUALITY_STOCK,
        SUM(IFNULL(SPEME, 0)) AS BLOCKED_STOCK
      FROM \`${DATASET}.MM_MARD\`
      WHERE SUBSTR(MATNR, 1, 1) IN (${CLASS_IN})
      GROUP BY WERKS, MATNR
    ),
    usage AS (
      SELECT WERKS, MATNR, ANY_VALUE(MAKTX) AS MAKTX,
        GREATEST(SUM(CASE WHEN BWART = '261' THEN ABS(IFNULL(ERFMG, 0)) ELSE -ABS(IFNULL(ERFMG, 0)) END), 0) AS USAGE_QTY,
        GREATEST(SUM(IF(BUDAT BETWEEN @recentFrom AND @recentTo,
          CASE WHEN BWART = '261' THEN ABS(IFNULL(ERFMG, 0)) ELSE -ABS(IFNULL(ERFMG, 0)) END, 0)), 0) AS USAGE_14
      FROM \`${DATASET}.MM_MB51\`
      WHERE BWART IN ('261', '262')
        AND BUDAT BETWEEN @fromDate AND @toDate
        AND SUBSTR(MATNR, 1, 1) IN (${CLASS_IN})
      GROUP BY WERKS, MATNR
    ),
    po_item AS (
      SELECT
        MIN(EINDT) AS EINDT_N,
        EBELN, EBELP,
        CAST(ANY_VALUE(MATNR) AS STRING) AS MATNR,
        CAST(ANY_VALUE(WERKS) AS STRING) AS WERKS,
        MAX(MENGE) AS MENGE,
        SUM(CASE WHEN BWART = 102 THEN -IFNULL(MENGE_GR, 0) ELSE IFNULL(MENGE_GR, 0) END) AS GR_QTY,
        IFNULL(ANY_VALUE(NETPR), 0) AS NETPR
      FROM \`${DATASET}.MM_ZMMR0020\`
      GROUP BY EBELN, EBELP
    ),
    po AS (
      SELECT WERKS, MATNR,
        COUNT(*) AS OPEN_COUNT,
        SUM(MENGE - GR_QTY) AS OPEN_QTY,
        SUM((MENGE - GR_QTY) * NETPR) AS OPEN_VALUE,
        COUNTIF(EINDT_N < @todayInt) AS OVERDUE_COUNT
      FROM po_item
      WHERE MENGE > GR_QTY
        AND SUBSTR(MATNR, 1, 1) IN (${CLASS_IN})
        AND EINDT_N >= @overdueCutoff
      GROUP BY WERKS, MATNR
    ),
    master AS (
      SELECT CAST(WERKS AS STRING) AS WERKS, MATNR,
        ANY_VALUE(MAKTX) AS MAKTX,
        ANY_VALUE(MEINS) AS MEINS,
        MAX(IFNULL(VERPR, 0)) AS VERPR,
        MAX(IFNULL(PLIFZ, 0)) AS PLIFZ
      FROM \`${DATASET}.MM_ZMMR1140\`
      WHERE SUBSTR(MATNR, 1, 1) IN (${CLASS_IN})
      GROUP BY 1, 2
    ),
    -- 판정 대상 키 = 재고 키 ∪ 유효 PO 키 ∪ 양수 실소진 키. 재고 축 하나로 잡으면 재고 0 자재가 빠진다
    keys AS (
      SELECT WERKS, MATNR FROM stock WHERE ON_HAND != 0 OR QUALITY_STOCK != 0 OR BLOCKED_STOCK != 0
      UNION DISTINCT
      SELECT WERKS, MATNR FROM po
      UNION DISTINCT
      SELECT WERKS, MATNR FROM usage WHERE USAGE_QTY > 0
    )
    SELECT
      k.WERKS, k.MATNR,
      COALESCE(s.MATNR_T, m.MAKTX, u.MAKTX, '') AS MATNR_T,
      IFNULL(s.ON_HAND, 0) AS ON_HAND,
      IFNULL(s.QUALITY_STOCK, 0) AS QUALITY_STOCK,
      IFNULL(s.BLOCKED_STOCK, 0) AS BLOCKED_STOCK,
      IFNULL(m.MEINS, '') AS MEINS,
      IFNULL(m.VERPR, 0) AS VERPR,
      IFNULL(m.PLIFZ, 0) AS PLIFZ,
      IFNULL(u.USAGE_QTY, 0) AS USAGE_QTY,
      IFNULL(u.USAGE_14, 0) AS USAGE_14,
      IFNULL(p.OPEN_COUNT, 0) AS OPEN_COUNT,
      IFNULL(p.OPEN_QTY, 0) AS OPEN_QTY,
      IFNULL(p.OPEN_VALUE, 0) AS OPEN_VALUE,
      IFNULL(p.OVERDUE_COUNT, 0) AS OVERDUE_COUNT
    FROM keys k
    LEFT JOIN stock s ON s.WERKS = k.WERKS AND s.MATNR = k.MATNR
    LEFT JOIN usage u ON u.WERKS = k.WERKS AND u.MATNR = k.MATNR
    LEFT JOIN po p ON p.WERKS = k.WERKS AND p.MATNR = k.MATNR
    LEFT JOIN master m ON m.WERKS = k.WERKS AND m.MATNR = k.MATNR
  `;
}

/** 실소진 개월 — `MaterialFact.actualUsageByMonths[3]` 자리에 넣는다(/materials 와 같은 배열 규약) */
const USAGE_MONTHS_INDEX = 3;

/** /materials 의 MaterialFact + 최근 14일 실소진. 모양이 같아 귀속 엔진에 그대로 넣는다 */
export type Flow3dMaterialFact = MaterialFact & {
  /** 최근 14일(14일 전 ~ 어제) MB51 261-262 순소요, 음수는 0 — 재고 0 자재의 판정 대상 필터 */
  recentUsage14: number;
};

/** buildFlow3dMaterialQuery 결과 → Flow3dMaterialFact */
export function toFlow3dMaterialFacts(rows: Record<string, unknown>[]): Flow3dMaterialFact[] {
  return rows.map((row) => {
    const onHand = toNumber(row.ON_HAND);
    const unitPrice = toNumber(row.VERPR);
    const leadTime = toNumber(row.PLIFZ);
    const actualUsageByMonths = Array<number>(13).fill(0);
    actualUsageByMonths[USAGE_MONTHS_INDEX] = Math.round(toNumber(row.USAGE_QTY) * 1_000_000) / 1_000_000;
    return {
      materialCode: String(row.MATNR ?? ''),
      materialName: String(row.MATNR_T ?? ''),
      werks: String(row.WERKS ?? ''),
      onHand,
      qualityStock: toNumber(row.QUALITY_STOCK),
      blockedStock: toNumber(row.BLOCKED_STOCK),
      actualUsageByMonths,
      directBomParentCount: 0,
      unit: String(row.MEINS ?? '') || 'EA',
      unitPrice,
      stockValue: onHand * unitPrice,
      openPoQty: toNumber(row.OPEN_QTY),
      openPoValue: toNumber(row.OPEN_VALUE),
      openPoCount: toNumber(row.OPEN_COUNT),
      overduePoCount: toNumber(row.OVERDUE_COUNT),
      leadTimeDays: leadTime > 0 ? leadTime : null,
      recentUsage14: Math.max(0, toNumber(row.USAGE_14)),
    };
  });
}

/**
 * 완제품·상품의 생산투입 순소요(MB51 261-262) 일별 행.
 * `actions/dashboard-actions.ts` fetchRawData 의 consumptionQuery 와 같은 식이다('use server' 파일이라 import 할 수 없어 같은 SQL 을 둔다).
 * BOX 전기분은 SD_MARA.UMREZ_BOX 로 기본단위 환산.
 */
export function buildProductConsumptionQuery(fromDate: string, toDate: string): string {
  if (!/^\d{8}$/.test(fromDate) || !/^\d{8}$/.test(toDate)) throw new Error('날짜는 yyyyMMdd 여야 합니다.');
  return `
    SELECT
      B.MATNR,
      B.BUDAT,
      SUM(
        (CASE WHEN B.BWART = '261' THEN 1 ELSE -1 END) * ABS(IFNULL(B.ERFMG, 0)) *
        (CASE
          WHEN B.ERFME = 'BOX' AND IFNULL(M.MEINS, '') <> 'BOX' THEN IFNULL(M.UMREZ_BOX, 1)
          ELSE 1
        END)
      ) AS NET_QTY
    FROM \`${DATASET}.MM_MB51\` AS B
    LEFT JOIN \`${DATASET}.SD_MARA\` AS M ON M.MATNR = B.MATNR
    WHERE B.BUDAT BETWEEN '${fromDate}' AND '${toDate}'
      AND B.BWART IN ('261', '262')
      AND B.MATNR BETWEEN '50000000' AND '69999999'
    GROUP BY B.MATNR, B.BUDAT
  `;
}

export interface ProductConsumptionRow {
  MATNR: string;
  /** yyyyMMdd */
  BUDAT: string;
  NET_QTY: number;
}

export function toProductConsumptionRows(rows: Record<string, unknown>[]): ProductConsumptionRow[] {
  return rows.map((row) => {
    const rawDate = typeof row.BUDAT === 'object' && row.BUDAT !== null && 'value' in row.BUDAT
      ? (row.BUDAT as { value: unknown }).value
      : row.BUDAT;
    return {
      MATNR: String(row.MATNR ?? ''),
      BUDAT: String(rawDate ?? '').replace(/-/g, '').slice(0, 8),
      NET_QTY: toNumber(row.NET_QTY),
    };
  });
}
