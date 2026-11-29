/**
 * 재고 흐름 3D 탭 로더 — 클라이언트를 주입받는다
 *
 * 액션(actions/flow3d-actions.ts)과 검증(scripts/verify-flow3d.mjs)이 **같은 함수**를 쓰게 하려고 여기 둔다.
 * 'use server' 파일은 Next 런타임 밖에서 못 불러오고, 클라이언트 싱글톤(lib/admin-auth·lib/bigquery)은
 * next/headers·import 시점 throw 를 끌고 온다. 그래서 Supabase·BigQuery 실행 함수를 인자로 받는다.
 *
 * ⚠️ PostgREST 는 응답을 max-rows = 1000 에서 자른다. 전부 range() 페이징이고, 페이지 경계에서
 *    행이 겹치거나 빠지지 않게 **유일한 키로 정렬**한다(비유일 정렬 + range 는 순서가 흔들린다).
 *    원본 actions/weekly-actions.ts·lib/bom/mart.ts 는 비유일 키로만 정렬한다 — 기존 버그 후보로 따로 보고됐다.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { WeeklySnapshotRow } from '@/lib/weekly/board';
import type { WeeklyCm } from '@/lib/weekly/classification';
import { buildDispoMasterQuery } from '@/lib/weekly/queries';
import { toBomLeafRow } from '@/lib/bom/leaf';
import type { BomLeafRow } from '@/types/material';
import { toFgDispoMap, type Flow3dDispoMasterRow } from '@/lib/flow3d/common';
import {
  buildFlow3dMaterialQuery,
  buildProductConsumptionQuery,
  toFlow3dMaterialFacts,
  toProductConsumptionRows,
  type Flow3dMaterialFact,
  type ProductConsumptionRow,
} from '@/lib/flow3d/queries';

const PAGE = 1000;

/** BigQuery 실행 함수. 액션은 lib/bigquery 싱글톤, 검증은 스크립트의 클라이언트를 넘긴다 */
export type Flow3dQueryFn = (
  query: string,
  params?: Record<string, unknown>,
  types?: Record<string, unknown>,
) => Promise<Record<string, unknown>[]>;

/** range() 페이징 공용. 쿼리 빌더는 일회용이라 페이지마다 새로 만든다 */
async function fetchAllPages<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  label: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(`${label} 조회 실패: ${error.message}`);
    const page = (data || []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/* ------------------------------------------------------------------ */
/* Supabase                                                             */
/* ------------------------------------------------------------------ */

/** 주차 목록 (최신순). 주차당 1행씩 커서로 내려간다 — 한 방 select + distinct 는 1000행 상한에서 최신 주차만 남긴다 */
export async function loadFlow3dWeeks(supabase: SupabaseClient, limit = 26): Promise<string[]> {
  const weeks: string[] = [];
  let cursor: string | null = null;
  for (let step = 0; step < limit; step += 1) {
    let query = supabase
      .from('snop_weekly_inventory_snapshots')
      .select('week_end_date')
      .order('week_end_date', { ascending: false })
      .limit(1);
    if (cursor) query = query.lt('week_end_date', cursor);
    const { data, error } = await query;
    if (error) throw new Error(`주차 목록 조회 실패: ${error.message}`);
    const week = data?.[0]?.week_end_date ? String(data[0].week_end_date) : null;
    if (!week) break;
    weeks.push(week);
    cursor = week;
  }
  return weeks;
}

/** 한 주차 스냅샷 전 행. PK(week_end_date, material_code, storage_scope) 순으로 정렬해 페이징한다 */
export function loadFlow3dSnapshotRows(supabase: SupabaseClient, weekEnd: string): Promise<WeeklySnapshotRow[]> {
  return fetchAllPages<WeeklySnapshotRow>(
    (from, to) =>
      supabase
        .from('snop_weekly_inventory_snapshots')
        .select('*')
        .eq('week_end_date', weekEnd)
        .order('material_code')
        .order('storage_scope')
        .range(from, to),
    '주간 스냅샷',
  );
}

/** 이 주차 행이 실제로 적재된 시각. 가장 늦게 쓰인 행 기준 */
export async function loadFlow3dCapturedAt(supabase: SupabaseClient, weekEnd: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('snop_weekly_inventory_snapshots')
    .select('created_at')
    .eq('week_end_date', weekEnd)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) return null;
  return data?.[0]?.created_at ? String(data[0].created_at) : null;
}

/**
 * SKU → CM 매핑(`snop_cm_mapping`). 지금은 0행이지만 행이 1000을 넘는 날 잘리지 않게 PK(material_code) 정렬 페이징.
 * 조회 실패는 /weekly 와 같이 빈 맵(카테고리 기본값)으로 진행한다.
 */
export async function loadFlow3dCmMapping(supabase: SupabaseClient): Promise<Map<string, WeeklyCm>> {
  try {
    const rows = await fetchAllPages<{ material_code: string; cm_code: string }>(
      (from, to) => supabase.from('snop_cm_mapping').select('material_code, cm_code').order('material_code').range(from, to),
      'CM 매핑',
    );
    return new Map(rows.map((row) => [String(row.material_code), row.cm_code as WeeklyCm]));
  } catch (error) {
    console.warn('⚠️ CM 매핑 조회 실패, 카테고리 기본값으로 진행합니다:', error instanceof Error ? error.message : error);
    return new Map();
  }
}

/**
 * BOM 마트 리프 — 코드 목록으로. PK(root_matnr, material_code, werks) **복합 정렬**로 페이징한다.
 * lib/bom/mart.ts fetchByCodes 는 root_matnr 단독 정렬이라 쓰지 않는다. in() 이 길면 URL 제한에 걸려 200개씩 자른다.
 */
export async function loadFlow3dBomLeaves(
  supabase: SupabaseClient,
  column: 'root_matnr' | 'material_code',
  codes: string[],
): Promise<BomLeafRow[]> {
  const unique = [...new Set(codes)];
  const out: BomLeafRow[] = [];
  for (let index = 0; index < unique.length; index += 200) {
    const slice = unique.slice(index, index + 200);
    const rows = await fetchAllPages<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('snop_bom_leaf')
          .select('*')
          .in(column, slice)
          .order('root_matnr')
          .order('material_code')
          .order('werks')
          .range(from, to),
      'BOM 마트',
    );
    out.push(...rows.map(toBomLeafRow));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* BigQuery                                                             */
/* ------------------------------------------------------------------ */

/** 완제품 DISPO 마스터(/weekly 적재와 같은 쿼리) → SKU 별 대표 DISPO. [코드, DISPO] 쌍(캐시에 넣기 위해) */
export async function loadFlow3dFgDispoPairs(query: Flow3dQueryFn): Promise<[string, string][]> {
  const rows = await query(buildDispoMasterQuery());
  return [...toFgDispoMap(rows as unknown as Flow3dDispoMasterRow[]).entries()];
}

export interface Flow3dDateWindow {
  /** yyyyMMdd */
  today: string;
  /** 실소진 집계 시작 = 오늘 − 3개월 (yyyyMMdd) */
  usageFrom: string;
  /** PO 납기 경과 컷 = 오늘 − 30일 (yyyyMMdd) */
  overdueCutoff: string;
  /** 생산투입 ADS 보충 조회 시작 (yyyyMMdd) — /delivery 와 같은 max(90일 전, 이번 달 1일) 중 이른 날 */
  consumptionFrom: string;
  /** 최근 14일 실소진 구간 = 14일 전 ~ 어제 (yyyyMMdd) */
  recentFrom: string;
  recentTo: string;
}

/** 부족 판정·자재 노드용 자재 사실 (키 = 재고 ∪ 유효 PO ∪ 양수 실소진) */
export async function loadFlow3dMaterialFacts(query: Flow3dQueryFn, window: Flow3dDateWindow): Promise<Flow3dMaterialFact[]> {
  const rows = await query(
    buildFlow3dMaterialQuery(),
    {
      fromDate: window.usageFrom,
      toDate: window.today,
      todayInt: Number(window.today),
      overdueCutoff: Number(window.overdueCutoff),
      recentFrom: window.recentFrom,
      recentTo: window.recentTo,
    },
    { fromDate: 'STRING', toDate: 'STRING', todayInt: 'INT64', overdueCutoff: 'INT64', recentFrom: 'STRING', recentTo: 'STRING' },
  );
  return toFlow3dMaterialFacts(rows);
}

/** 완제품·상품 생산투입 순소요 일별 — ADS 보충용 */
export async function loadFlow3dProductConsumption(
  query: Flow3dQueryFn,
  window: Flow3dDateWindow,
): Promise<ProductConsumptionRow[]> {
  return toProductConsumptionRows(await query(buildProductConsumptionQuery(window.consumptionFrom, window.today)));
}
