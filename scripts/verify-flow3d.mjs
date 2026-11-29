/**
 * 재고 흐름 3D 탭(/flow-3d) 데이터 계층 읽기 전용 검증
 *
 * 이 저장소에는 테스트 프레임워크가 없다. 앱이 쓰는 **같은 로더(lib/flow3d/loaders.ts)·같은 빌더(lib/flow3d/*)**를
 * 실데이터로 돌리고 불변식을 확인한다. **아무 것도 쓰지 않는다**(BigQuery SELECT · Supabase 조회만).
 * 'use server' 액션은 Next 밖에서 못 불러오므로 실행 클라이언트만 이 스크립트가 만든다(주입형 로더).
 * 예외: /delivery 원천(getDashboardData)은 'use server' 라 납품 쿼리를 같은 식으로 여기서 돌려 analyzeSnopData 에 넣는다.
 *
 *   npm run verify:flow3d            # 최신 마감 주차
 *   npm run verify:flow3d -- 2026-11-22
 *
 * 확인하는 것
 *   0. 주차 검증 — 형식·실재 날짜·일요일·적재 목록 밖이면 「없는 주차입니다」
 *   1. 뷰 A 공장별 제품 재고금액 합 = 같은 주차 /weekly 팀별 합계(3그룹, 원 단위). 전주만 있는 공장 노드 유지
 *   2. 창고그룹 3개 합 = 공장 합계, 저장위치 3000 미포함
 *   3. SHIP 엣지 합 = 주간 출고금액 합계, 엣지 양 끝·노드 id 유일
 *   4. 뷰 B CM1·CM2·CM3 각각 완제품 재고금액 = /weekly 팀별 그 CM 행 합(3그룹), plants
 *   5. 자재 배분 지분합 = 1, 자재 노드 금액 합 = 배분금액 합, 뷰 A 자재 합 = /materials 자재 합
 *   6. ADS 음수 0건(생산투입만 있는 SKU 보충 포함), 단가 없는 품목은 unpricedItemCount, 소진일 단가 일치, dispo null 보존
 *   7. 캐시 항목(gzip+base64) 2MB 미만 — 뷰 A(flow3d-v6-plant) · 뷰 B(flow3d-v6-cm, CM 별) 각각
 *   8. 자재 부족 — 재고 0·실소진>0·PO 부족 자재를 독립 SELECT 로 세서 전부 HIGH 로 들어갔는지(교차 검토 [HIGH]1 재발 방지)
 *   9. 미납 SKU 수·주문행 수 = /delivery 경로(analyzeSnopData) — 전체·CM 별
 *  10. 노드 색 RISK = HIGH 경고 1건 이상(MEDIUM 만이면 RISK 아님), latestPriceMonth
 */

import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_URL = pathToFileURL(ROOT + '/').href;

// Next 런타임 밖 셰임: '@/...' 별칭, 'next/cache' 는 통과 함수(캐시 없이 매번 실데이터를 읽는다)
const NEXT_CACHE_SHIM =
  'data:text/javascript,' +
  encodeURIComponent(`
    export const unstable_cache = (fn) => fn;
    export const revalidateTag = () => {};
    export const updateTag = () => {};
  `);
register(
  'data:text/javascript,' +
    encodeURIComponent(`
      const ROOT = ${JSON.stringify(ROOT_URL)};
      const NEXT_CACHE_SHIM = ${JSON.stringify(NEXT_CACHE_SHIM)};
      export async function resolve(specifier, context, nextResolve) {
        if (specifier === 'next/cache') return { url: NEXT_CACHE_SHIM, format: 'module', shortCircuit: true };
        if (specifier.startsWith('@/')) {
          const base = ROOT + specifier.slice(2);
          for (const ext of ['.ts', '.tsx', '/index.ts', '']) {
            try { return await nextResolve(base + ext, context); } catch {}
          }
        }
        return nextResolve(specifier, context);
      }
    `),
  import.meta.url,
);

// dotenv 가 없으므로 .env.local 을 직접 읽는다.
for (const line of readFileSync(`${ROOT}/.env.local`, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (!match) continue;
  let value = match[2].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  process.env[match[1]] = value;
}

const { BigQuery } = await import(
  pathToFileURL(`${ROOT}/node_modules/@google-cloud/bigquery/build/src/index.js`).href
);
const { createClient } = await import('@supabase/supabase-js');

const { buildWeeklyBoard, resolveCm } = await import('@/lib/weekly/board');
const {
  FBH_MIRROR_STORAGE_LOCATIONS, OTHER_STORAGE_LOCATIONS, isFbhMirrorLocation, categoryOfMaterial,
} = await import('@/lib/weekly/classification');
const { weekRangeOf, isConsecutiveWeek, seoulToday } = await import('@/lib/weekly/week');
const { analyzeSnopData } = await import('@/lib/analysis');
const { MAX_BOM_LEVEL } = await import('@/lib/bom/explosion-sql');
const { buildMaterialRequirementQuery } = await import('@/lib/material/requirement-sql');
const materialQueries = await import('@/lib/material/queries');
const { getEndingInventoryPrices } = await import('@/lib/ending-inventory-price');
const common = await import('@/lib/flow3d/common');
const loaders = await import('@/lib/flow3d/loaders');
const { buildPlantMap, buildMaterialEntries, shortageAlertOf, createDispoResolver, skuSegmentOf, FLOW3D_SCOPES } =
  await import('@/lib/flow3d/plant-map');
const { FLOW3D_CMS } = await import('@/types/flow3d');
const { allocateCmMaterials, buildCmFlow, categoriesOfCm, cmRootsOf, createCmResolver, normalizeFlow3dCm, shareSumOf } =
  await import('@/lib/flow3d/cm-flow');

// .env.local 의 개인키는 `\\n`(백슬래시 두 개)로 저장돼 있다. 한 개만 풀면 OpenSSL 이 키를 못 읽는다(스크립트 안에서만 정규화).
const bq = new BigQuery({
  projectId: process.env.GOOGLE_PROJECT_ID || 'harimfood-361004',
  credentials: {
    client_email: process.env.GOOGLE_CLIENT_EMAIL,
    private_key: String(process.env.GOOGLE_PRIVATE_KEY).replace(/\\+n/g, '\n'),
  },
});
const runQuery = async (query, params, types) => (await bq.query({ query, params, types }))[0];

// ⚠️ service_role 키만 쓴다. anon 키는 RLS 에 막혀 0행이 「정상 데이터」처럼 읽힌다 — 그 경로로 PASS 를 내면 안 된다.
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '';
if (!SERVICE_KEY) {
  console.log('\n⛔ SKIP: SUPABASE_SERVICE_ROLE_KEY 없음 — 불변식 1~10 미검증(anon 키는 RLS 에 막혀 0행이 읽히므로 대신 쓰지 않는다)');
  process.exit(1);
}
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
};
const won = (value) => `${Math.round(value).toLocaleString('ko-KR')}원`;
const sum = (list, pick) => list.reduce((acc, item) => acc + pick(item), 0);
const sameWon = (a, b) => Math.abs(a - b) < 1;
const unwrap = (rows) =>
  rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value && typeof value === 'object' && !Array.isArray(value) && 'value' in value ? value.value : value,
      ]),
    ),
  );
const throwsWeek = (fn) => { try { fn(); return false; } catch (error) { return String(error?.message).startsWith('없는 주차입니다'); } };

/* ================================================================== */
/* 데이터 적재 — 운영 로더 그대로                                         */
/* ================================================================== */

const window = common.flow3dDateWindow(seoulToday());
const weeks = await loaders.loadFlow3dWeeks(supabase);
if (weeks.length === 0) {
  console.log('\n❌ 주차 목록 0행 — RLS 차단 또는 키 오류 의심(정상 데이터로 받아들이지 않는다)');
  process.exit(1);
}
const requested = common.parseFlow3dWeekParam(process.argv[2]);
if (requested) common.assertWeekLoaded(requested, weeks);
const currentWeekEnd = weekRangeOf(window.todayIso).weekEnd;
const targetWeek = requested || weeks.filter((w) => w < currentWeekEnd)[0] || weeks[0];
const priorWeek = weeks.find((week) => week < targetWeek) || null;
const comparable = !!priorWeek && isConsecutiveWeek(priorWeek, targetWeek);

console.log(`\n기준 주차 ${targetWeek} (최신 마감) · 전주 ${comparable ? priorWeek : '비교 불가'} · 오늘(KST) ${window.todayIso}`);
console.log(`미납 구간 ${window.monthStartIso}~${window.todayIso} · 자재 실소진 ${window.usageFrom}~${window.today}(${window.usageWindowDays}일)`);
console.log('데이터 읽는 중 (운영 로더 · BigQuery SELECT · Supabase 조회)…');

const [current, previous, cmMapping, capturedAt, fgDispoPairs, facts, consumption, materialsStockRows, materialsPoRows, reqRows, usageRows, orders, prices] =
  await Promise.all([
    loaders.loadFlow3dSnapshotRows(supabase, targetWeek),
    comparable ? loaders.loadFlow3dSnapshotRows(supabase, priorWeek) : Promise.resolve([]),
    loaders.loadFlow3dCmMapping(supabase),
    loaders.loadFlow3dCapturedAt(supabase, targetWeek),
    loaders.loadFlow3dFgDispoPairs(runQuery),
    loaders.loadFlow3dMaterialFacts(runQuery, window),
    loaders.loadFlow3dProductConsumption(runQuery, window),
    // /materials 화면 원천(대조용) — actions/material-actions.ts getMaterialFacts 와 같은 빌더·파라미터
    runQuery(materialQueries.buildMaterialStockQuery(),
      { fromDate: shiftMonths(window.today, -12), toDate: window.today },
      { fromDate: 'STRING', toDate: 'STRING' }),
    runQuery(materialQueries.buildOpenPoQuery(),
      { todayInt: Number(window.today), overdueCutoff: Number(window.overdueCutoff) }, { todayInt: 'INT64', overdueCutoff: 'INT64' }),
    // /materials BOM 소요 — actions/material-actions.ts getMaterialRequirements 와 같은 빌더·파라미터
    runQuery(buildMaterialRequirementQuery('RAW_AND_PACKAGING'),
      { maxLevel: MAX_BOM_LEVEL, plants: [], fromDate: shiftMonths(window.today, -12), toDate: window.today },
      { maxLevel: 'INT64', plants: ['STRING'], fromDate: 'STRING', toDate: 'STRING' }),
    // getProductUsage(3) 와 같은 빌더
    runQuery(materialQueries.buildProductUsageQuery(),
      { fromDate: window.usageFrom, toDate: window.today }, { fromDate: 'STRING', toDate: 'STRING' }),
    // /delivery 원천 — actions/dashboard-actions.ts fetchRawData 의 납품 쿼리와 같은 식
    runQuery(`
      SELECT A.VBELN, A.POSNR, A.MATNR, A.ARKTX, A.NETWR, A.WAERK, A.VDATU, A.NAME1, A.KUNNR, A.WERKS, A.LGORT,
        CASE WHEN A.VRKME='BOX' AND M.MEINS<>'BOX' THEN A.KWMENG*IFNULL(M.UMREZ_BOX,1) ELSE A.KWMENG END as KWMENG,
        CASE WHEN A.VRKME='BOX' AND M.MEINS<>'BOX' THEN IFNULL(A.LFIMG_LIPS,0)*IFNULL(M.UMREZ_BOX,1) ELSE IFNULL(A.LFIMG_LIPS,0) END as LFIMG_LIPS,
        M.MEINS, IFNULL(M.UMREZ_BOX,1) as UMREZ_BOX
      FROM \`harimfood-361004.harim_sap_bi.SD_ZASSDDV0020\` A
      LEFT JOIN \`harimfood-361004.harim_sap_bi.SD_MARA\` M ON A.MATNR = M.MATNR
      WHERE A.VDATU BETWEEN '${window.consumptionFrom}' AND '${window.today}' AND A.MATNR BETWEEN '50000000' AND '69999999'
    `),
    getEndingInventoryPrices().catch(() => ({ available: false, asOfMonth: '' })),
  ]);

function shiftMonths(ymd, months) {
  const date = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

if (current.length === 0) {
  console.log(`\n❌ ${targetWeek} 스냅샷 0행 — RLS 차단 의심(정상 데이터로 받아들이지 않는다)`);
  process.exit(1);
}

const fgDispo = new Map(fgDispoPairs);
const materialsFacts = materialQueries.mergeMaterialFacts(materialsStockRows, materialsPoRows);
const requirements = materialQueries.toMaterialRequirements(reqRows);
const production = materialQueries.toProductUsage(usageRows);
const analysis = analyzeSnopData(unwrap(orders), [], [], [], window.monthStartIso, window.todayIso, '', consumption);
const baseSignals = common.toProductSignals(analysis.integratedArray);
const { signals, supplemented } = common.supplementUsageOnlySignals(baseSignals, consumption, window.today);

const weekInput = {
  weekEnd: targetWeek,
  capturedAt,
  current, previous, cmMapping, fgDispo,
  productSignals: signals,
  materialFacts: facts,
  materialRequirements: requirements,
  usageWindowDays: window.usageWindowDays,
  backorderWindowLabel: `${window.monthStartIso}~${window.todayIso} 납품요청분, 오늘 이후 요청분 제외`,
  notes: [],
  latestPriceMonth: common.latestPriceMonthOf(current, prices.available ? prices.asOfMonth : null),
};

const plantMap = buildPlantMap(weekInput);
const cmViews = [];
for (const cm of FLOW3D_CMS) {
  const roots = cmRootsOf(weekInput, cm, production.map((row) => row.matnr));
  const cmLeaves = await loaders.loadFlow3dBomLeaves(supabase, 'root_matnr', roots);
  if (cmLeaves.length === 0) {
    console.log(`\n❌ ${cm} BOM 리프 0행 — snop_bom_leaf RLS 차단 또는 마트 미적재 의심`);
    process.exit(1);
  }
  const sharedLeaves = await loaders.loadFlow3dBomLeaves(supabase, 'material_code', cmLeaves.map((leaf) => leaf.materialCode));
  const rootSet = new Set(roots);
  const allocation = allocateCmMaterials({ cm, leaves: [...cmLeaves, ...sharedLeaves], production, isCmRoot: (code) => rootSet.has(code), facts });
  cmViews.push({ cm, roots, leafCount: cmLeaves.length + sharedLeaves.length, allocation, flow: buildCmFlow({ ...weekInput, allocation }) });
}
const allCmNodes = cmViews.flatMap((view) => view.flow.nodes);
const nodesOf = (view, kind) => view.nodes.filter((node) => node.kind === kind);

console.log(`스냅샷 ${current.length.toLocaleString()}행(전주 ${previous.length.toLocaleString()}) · CM 매핑 ${cmMapping.size} · 자재 사실 ${facts.length.toLocaleString()}(/materials ${materialsFacts.length.toLocaleString()}) · 납품 ${orders.length.toLocaleString()}행 · 생산투입 ${consumption.length.toLocaleString()}행`);
console.log(`  ${cmViews.map((v) => `${v.cm} 완제품 후보 ${v.roots.length}·리프 ${v.leafCount.toLocaleString()}`).join(' · ')}`);

const boardAll = buildWeeklyBoard({ current, previous, cmMapping, scopes: FLOW3D_SCOPES });
const boardDefault = buildWeeklyBoard({ current, previous, cmMapping, scopes: ['PLANT', 'LOGISTICS'] });

console.log('\n[0] 주차 검증 — 없는 주차는 「없는 주차입니다」');
{
  check('미지정 = 최신 마감(null)', common.parseFlow3dWeekParam(undefined) === null && common.parseFlow3dWeekParam('') === null);
  check('형식 오류', throwsWeek(() => common.parseFlow3dWeekParam('2026/11/22')) && throwsWeek(() => common.parseFlow3dWeekParam('latest')));
  check('없는 날짜(2026-02-29)', throwsWeek(() => common.parseFlow3dWeekParam('2026-02-29')));
  check('일요일 아님(토요일 2026-11-21)', throwsWeek(() => common.parseFlow3dWeekParam('2026-11-21')));
  check('적재 목록 밖(2020-01-05)', throwsWeek(() => common.assertWeekLoaded(common.parseFlow3dWeekParam('2020-01-05'), weeks)));
  check('정상 주차 통과', common.parseFlow3dWeekParam(targetWeek) === targetWeek);
  check('CM 요청값 검증: 계약 밖 값은 CM1', normalizeFlow3dCm('CM2') === 'CM2' && normalizeFlow3dCm('상품') === 'CM1' && normalizeFlow3dCm(undefined) === 'CM1');
  check('categoriesOfCm = cmOfCategory 역', categoriesOfCm('CM1').join() === '냉동' && categoriesOfCm('CM2').join() === 'HMI,즉석밥' && categoriesOfCm('CM3').join() === '라면');
}

console.log('\n[1] 뷰 A 공장별 제품 재고금액 합 = /weekly 팀별 합계 (3그룹)');
{
  const plantSum = sum(nodesOf(plantMap, 'PLANT'), (node) => node.stockValue);
  check('공장 노드 합 = /weekly(플랜트+물류+기타창고) 합계', sameWon(plantSum, boardAll.totals.stockValue) && sameWon(plantMap.totals.productStockValue, plantSum),
    `뷰 A ${won(plantSum)} = /weekly ${won(boardAll.totals.stockValue)}`);
  nodesOf(plantMap, 'PLANT').forEach((node) => console.log(`     ${node.label}: ${won(node.stockValue)} (전주 ${node.previousStockValue === null ? '-' : won(node.previousStockValue)}) · 소진일 ${node.coverageDays === null ? '-' : Math.round(node.coverageDays)} · ${node.health}${node.healthReason ? ` (${node.healthReason})` : ''}`));
  console.log(`     참고: /weekly 기본 화면(플랜트+물류) 합계 ${won(boardDefault.totals.stockValue)} · 기타창고 몫 ${won(boardAll.totals.stockValue - boardDefault.totals.stockValue)}`);
  const previousPlants = [...new Set(boardAll.rows.filter((row) => row.previousStockValue !== 0).map((row) => row.plant))];
  check('전주 재고가 있던 공장은 노드 유지', previousPlants.every((plant) => plantMap.nodes.some((node) => node.id === `plant:${plant}`)),
    previousPlants.join('·') || '(전주 비교 없음)');
}

console.log('\n[2] 창고그룹 3개 합 = 공장 합계, 저장위치 3000 미포함');
{
  nodesOf(plantMap, 'PLANT').forEach((plantNode) => {
    const storages = plantMap.nodes.filter((node) => node.kind === 'STORAGE' && node.plant === plantNode.plant);
    check(`${plantNode.plant} 창고 ${storages.length}개 합 = 공장`, storages.length === 3 && sameWon(sum(storages, (n) => n.stockValue), plantNode.stockValue),
      storages.map((n) => `${n.storageScope} ${won(n.stockValue)}`).join(' + '));
  });
  const scopes = new Set(current.map((row) => row.storage_scope));
  check('스냅샷 창고그룹이 PLANT/LOGISTICS/OTHER 뿐', [...scopes].every((scope) => FLOW3D_SCOPES.includes(scope)), [...scopes].join(','));
  const snapshotBuilder = readFileSync(`${ROOT}/lib/weekly/snapshot-builder.ts`, 'utf8');
  check('3000 은 완제품 적재 단계에서 제외(isFbhMirrorLocation)·기타창고 목록에 없음',
    FBH_MIRROR_STORAGE_LOCATIONS.includes('3000') && isFbhMirrorLocation('3000') &&
      !OTHER_STORAGE_LOCATIONS.includes('3000') && snapshotBuilder.includes('isFbhMirrorLocation('));
}

console.log('\n[3] SHIP 엣지 합 = 주간 출고금액 합계');
{
  const shipSum = sum(plantMap.edges.filter((edge) => edge.kind === 'SHIP'), (edge) => edge.value);
  check('뷰 A SHIP 합 = /weekly 출고금액(3그룹)', sameWon(shipSum, boardAll.totals.shippedValue) && sameWon(plantMap.totals.shippedValue, shipSum),
    `${won(shipSum)} = ${won(boardAll.totals.shippedValue)}`);
  const produceSum = sum(plantMap.edges.filter((edge) => edge.kind === 'PRODUCE'), (edge) => edge.value);
  check('뷰 A PRODUCE 합 = /weekly 생산금액(3그룹)', sameWon(produceSum, boardAll.totals.producedValue), `${won(produceSum)} = ${won(boardAll.totals.producedValue)}`);
  const ids = new Set(plantMap.nodes.map((node) => node.id));
  check('엣지 양 끝 노드가 모두 존재', plantMap.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to)) &&
    cmViews.every(({ flow }) => flow.edges.every((edge) => flow.nodes.some((n) => n.id === edge.from) && flow.nodes.some((n) => n.id === edge.to))));
  check('노드 id 유일', ids.size === plantMap.nodes.length && cmViews.every(({ flow }) => new Set(flow.nodes.map((n) => n.id)).size === flow.nodes.length));
}

console.log('\n[4] 뷰 B CM1·CM2·CM3 완제품 재고금액 = /weekly 팀별 그 CM 행 합');
for (const { cm, flow } of cmViews) {
  const cmRowsAll = boardAll.rows.filter((row) => row.cm === cm);
  const weeklyCm = sum(cmRowsAll, (row) => row.stockValue);
  const fg = flow.nodes.find((node) => node.id === `fg:${cm}`);
  check(`${cm}: productStockValue = /weekly ${cm} 행(3그룹)`, flow.cm === cm && sameWon(fg.stockValue, weeklyCm) && sameWon(flow.totals.productStockValue, weeklyCm),
    `${won(flow.totals.productStockValue)} = ${won(weeklyCm)} (${cmRowsAll.map((r) => `${r.plant}·${r.category}`).join(', ')})`);
  check(`${cm}: 출고 = /weekly ${cm} 출고`, sameWon(flow.totals.shippedValue, sum(cmRowsAll, (row) => row.shippedValue)), won(flow.totals.shippedValue));
  const stockedPlants = common.FLOW3D_PLANT_ORDER.filter((p) => cmRowsAll.some((r) => r.plant === p && r.stockValue !== 0));
  check(`${cm}: plants = 재고 있는 공장(K1→K2→K3)`, flow.plants.join() === stockedPlants.join(), flow.plants.join('·'));
  console.log(`     참고: /weekly 기본 화면(2그룹) ${cm} ${won(sum(boardDefault.rows.filter((r) => r.cm === cm), (r) => r.stockValue))} · 카테고리 ${flow.categories.join(',')}`);
}

console.log('\n[5] 자재 배분 지분합 = 1, 자재 노드 금액 합 = 배분금액 합, 뷰 A 자재 = /materials');
{
  for (const { cm, allocation, flow } of cmViews) {
    const badShare = allocation.insights.filter((insight) => Math.abs(shareSumOf(insight) - 1) > 1e-9);
    check(`${cm}: 귀속 엔진 지분합 = 1 (전 자재)`, badShare.length === 0 && allocation.insights.length > 0,
      `${allocation.insights.length.toLocaleString()}자재 중 위반 ${badShare.length}`);
    const allocatedSum = sum(allocation.materials, (m) => m.allocatedValue);
    const cmMaterialSum = sum(nodesOf(flow, 'MATERIAL_STAGE'), (node) => node.stockValue);
    check(`${cm}: 자재 노드 합 = 배분금액 합`, sameWon(cmMaterialSum, allocatedSum) && sameWon(flow.totals.materialStockValue, cmMaterialSum),
      `${won(cmMaterialSum)} = ${won(allocatedSum)} (지분 자재 ${allocation.materials.length.toLocaleString()}건, 공용 ${allocation.materials.filter((m) => m.share < 1).length})`);
  }
  const materialsSum = sum(materialsFacts.filter((fact) => common.materialClassOf(fact.materialCode)), (fact) => fact.stockValue);
  const plantMaterialSum = sum(nodesOf(plantMap, 'MATERIAL_STAGE'), (node) => node.stockValue);
  check('뷰 A 자재 노드 합 = /materials 자재 재고금액 합', sameWon(plantMaterialSum, materialsSum) && sameWon(plantMap.totals.materialStockValue, plantMaterialSum),
    `${won(plantMaterialSum)} = ${won(materialsSum)}`);
  const flowByKey = new Map(facts.map((fact) => [`${fact.werks}|${fact.materialCode}`, fact]));
  const mismatched = materialsFacts.filter((fact) => fact.onHand !== 0 && !sameWon(flowByKey.get(`${fact.werks}|${fact.materialCode}`)?.stockValue ?? NaN, fact.stockValue));
  check('재고 키 자재별 금액 = /materials (원 단위)', mismatched.length === 0, `불일치 ${mismatched.length}`);
  const unsourced = [...nodesOf(plantMap, 'MATERIAL_STAGE'), ...allCmNodes.filter((node) => node.kind === 'MATERIAL_STAGE')]
    .filter((node) => node.materialClass === '반제품' || node.materialClass === '자사소재');
  check('반제품·자사소재 노드 = 0원·UNKNOWN·엣지 없음',
    unsourced.every((node) => node.stockValue === 0 && node.health === 'UNKNOWN') &&
      ![...plantMap.edges, ...cmViews.flatMap((v) => v.flow.edges)].some((edge) => unsourced.some((node) => node.id === edge.from || node.id === edge.to)),
    `${unsourced.length}개`);
}

console.log('\n[6] ADS·단가없음·소진일 단가·dispo null');
{
  check('탭 ADS(90) 음수 0건(보충 포함)', [...signals.values()].every((signal) => signal.ads90 >= 0), `${signals.size.toLocaleString()}품목`);
  check('생산투입분 ADS 음수 0건(262 취소 초과는 0)', analysis.integratedArray.every((item) => item.inventory.usageAds90 >= 0));
  const negativeTotal = analysis.integratedArray.filter((item) => item.inventory.ads90 < 0).length;
  console.log(`     참고: 원천 ADS(90) 음수 ${negativeTotal}품목(반품 초과) → 탭에서는 0`);
  const usageOnlyCodes = new Set();
  const net90 = new Map();
  const from90 = shiftDays(window.today, -90);
  consumption.forEach((row) => { if (row.BUDAT >= from90) net90.set(row.MATNR, (net90.get(row.MATNR) || 0) + row.NET_QTY); });
  net90.forEach((net, code) => { if (net > 0 && !baseSignals.has(code)) usageOnlyCodes.add(code); });
  check('생산투입만 있는 SKU 전부 ADS 보충', [...usageOnlyCodes].every((code) => (signals.get(code)?.ads90 || 0) > 0),
    `${usageOnlyCodes.size}품목 보충(예 ${supplemented.slice(0, 3).join(', ') || '-'}) · 50005762 ${signals.get('50005762') ? `ADS ${signals.get('50005762').ads90.toFixed(1)}` : '신호 없음(최근 90일 순투입 없음)'}`);

  const unpricedFacts = facts.filter((fact) => common.materialClassOf(fact.materialCode) && fact.onHand > 0 && !(fact.unitPrice > 0));
  const unpricedMaterialNodes = sum(nodesOf(plantMap, 'MATERIAL_STAGE'), (node) => node.unpricedItemCount);
  check('뷰 A 자재 단가없음 = 재고 있고 단가 0 인 자재 수', unpricedMaterialNodes === unpricedFacts.length, `${unpricedMaterialNodes} = ${unpricedFacts.length}`);
  const unpricedSkus = new Set(current.filter((row) => FLOW3D_SCOPES.includes(row.storage_scope) && row.stock_qty > 0 && row.price_source !== 'ENDING_INVENTORY').map((row) => row.material_code));
  check('뷰 A 완제품 단가없음 = 창고별 price_source 기준 단가없음 SKU 수', sum(nodesOf(plantMap, 'PLANT'), (n) => n.unpricedItemCount) === unpricedSkus.size, `${unpricedSkus.size}`);
  check('금액 0·단가없음 노드는 UNKNOWN', [...plantMap.nodes, ...allCmNodes].every((node) => !(node.stockValue === 0 && node.unpricedItemCount > 0) || node.health === 'UNKNOWN'));
  const missingReason = [...plantMap.nodes, ...allCmNodes].filter((node) => node.health !== 'NORMAL' && !node.healthReason);
  check('NORMAL 이 아닌 노드는 healthReason 필수', missingReason.length === 0, missingReason.map((n) => n.id).join(','));
  check('노드 소진일 음수 0건', [...plantMap.nodes, ...allCmNodes].every((node) => node.coverageDays === null || node.coverageDays >= 0));

  // 소진일 단가 일치 — 공장 노드 소진일을 SKU 수량 기준으로 독립 재계산: Σ금액 ÷ Σ(금액_i ÷ 소진일_i), 소진일_i = SKU 전체 재고수량 ÷ ADS
  const dispoOf = createDispoResolver(current, fgDispo);
  const skuQty = new Map();
  current.filter((row) => FLOW3D_SCOPES.includes(row.storage_scope)).forEach((row) => skuQty.set(row.material_code, (skuQty.get(row.material_code) || 0) + Math.max(0, row.stock_qty)));
  const coverageMismatch = nodesOf(plantMap, 'PLANT').filter((node) => {
    const rows = current.filter((row) => FLOW3D_SCOPES.includes(row.storage_scope) && skuSegmentOf(row.material_code, row.dispo, cmMapping).plant === node.plant);
    let daily = 0;
    rows.forEach((row) => {
      const ads = signals.get(row.material_code)?.ads90 || 0;
      const qty = skuQty.get(row.material_code) || 0;
      if (ads > 0 && qty > 0 && row.stock_qty > 0) daily += row.stock_value / (qty / ads);
    });
    const expected = daily > 0 ? node.stockValue / daily : null;
    return expected === null ? node.coverageDays !== null : Math.abs((node.coverageDays ?? -1) - expected) > 1e-6;
  });
  check('공장 노드 소진일 = 수량 기준 SKU 소진일의 금액가중(같은 원가)', coverageMismatch.length === 0, coverageMismatch.map((n) => n.id).join(','));

  // dispo null 보존 — 스냅샷에 있는 SKU 는 /weekly classifyRow 와 같은 입력(그 행의 dispo, null 포함)
  // 모든 창고 행이 dispo=null 인 SKU 만 본다(한 행만 null 이고 다른 행에 DISPO 가 있으면 그 DISPO 가 대표값이다)
  const codesWithDispo = new Set(current.filter((row) => row.dispo).map((row) => row.material_code));
  const mixedCodes = [...new Set(current.filter((row) => !row.dispo && codesWithDispo.has(row.material_code)).map((row) => row.material_code))];
  console.log(`     참고: 창고 행마다 dispo 가 null/값으로 섞인 SKU ${mixedCodes.length}품목 — 값이 있는 행의 DISPO 를 대표로 쓴다`);
  const nullDispoCodes = [...new Set(current.filter((row) => !row.dispo && !codesWithDispo.has(row.material_code)).map((row) => row.material_code))];
  const cmOf = createCmResolver(weekInput);
  const nullMismatch = nullDispoCodes.filter((code) => cmOf(code) !== resolveCm(code, categoryOfMaterial(code, null), cmMapping));
  const wouldDiffer = nullDispoCodes.filter((code) => fgDispo.has(code) && skuSegmentOf(code, fgDispo.get(code), cmMapping).cm !== skuSegmentOf(code, null, cmMapping).cm);
  check('스냅샷 dispo=null SKU 는 마스터로 재분류하지 않음', nullMismatch.length === 0 && nullDispoCodes.every((code) => dispoOf(code) === null),
    `${nullDispoCodes.length}품목 (마스터로 메웠다면 CM 이 바뀌었을 품목 ${wouldDiffer.length})`);
}

function shiftDays(ymd, days) {
  const date = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

console.log('\n[7] 캐시 항목 크기');
{
  const measure = (label, value) => {
    const json = JSON.stringify(value);
    const stored = gzipSync(json, { level: 9 }).toString('base64');
    check(`${label}: gzip+base64 후 2MB 미만`, stored.length < 2 * 1024 * 1024, `원본 ${(json.length / 1024).toFixed(0)}KB → 저장 ${(stored.length / 1024).toFixed(0)}KB`);
  };
  measure(`flow3d-v6-plant-${targetWeek}`, plantMap);
  for (const { cm, flow } of cmViews) measure(`flow3d-v6-cm-${targetWeek}-${cm}`, flow);
  measure(`flow3d-v6-material-facts-${window.today}`, facts);
  measure(`flow3d-v6-fg-usage-${window.today}`, consumption);
}

console.log('\n[8] 자재 부족 — 재고 0 자재는 최근 14일 실사용이 있을 때만');
const entries = buildMaterialEntries(facts, requirements, window.usageWindowDays);
const fullShortages = entries
  .map((entry) => ({ entry, alert: shortageAlertOf(entry, `mat:${common.plantOfWerks(entry.werks)}:${entry.materialClass}`) }))
  .filter((item) => item.alert);
{
  const exclusion = common.shortageExclusionOf(entries);
  const high = fullShortages.filter((item) => item.alert.severity === 'HIGH').length;
  const zeroStock = fullShortages.filter((item) => item.entry.onHand <= 0);
  console.log(`  MATERIAL_SHORTAGE 전체 ${fullShortages.length}건 (HIGH ${high} · MEDIUM ${fullShortages.length - high}) — 실소진 기준 (v5: 453건 · HIGH 399)`);
  console.log(`  그중 재고 0 자재 ${zeroStock.length}건 (HIGH ${zeroStock.filter((i) => i.alert.severity === 'HIGH').length})`);
  console.log(`  부족 판정 제외: 실소진 0 자재 ${exclusion.noUsageCount}품목(그중 BOM 소요 있음 ${exclusion.noUsageWithBomCount}) · 재고 0·최근 ${common.FLOW3D_RECENT_USAGE_DAYS}일 실사용 없음(사용 중단 추정) ${exclusion.discontinuedCount}품목`);
  check('criteria 에 사용 중단 추정 건수 노출', plantMap.criteria.items.some((item) => item.label === '부족 판정 제외' && item.text.includes(`${exclusion.discontinuedCount.toLocaleString('ko-KR')}품목은 사용 중단·대체 추정`)));
  const materialsKeys = new Set(materialsFacts.map((fact) => `${fact.werks}|${fact.materialCode}`));
  const newlyCaught = fullShortages.filter((item) => !materialsKeys.has(`${item.entry.werks}|${item.entry.materialCode}`));
  console.log(`  재고 0 자재 수정([HIGH]1)으로 잡히는 건(/materials 재고 축에 없던 자재×플랜트): ${newlyCaught.length}건 (HIGH ${newlyCaught.filter((i) => i.alert.severity === 'HIGH').length}) — v5 217건`);
  newlyCaught.sort((a, b) => b.entry.dailyUsage - a.entry.dailyUsage).slice(0, 3)
    .forEach(({ alert }) => console.log(`    - [${alert.severity}] ${alert.code} ${alert.name}: ${alert.reason}`));
  const sampleEntry = entries.find((entry) => entry.materialCode === '30003493' && entry.werks === '1023');
  const sample = fullShortages.find((item) => item.entry === sampleEntry);
  check('교차 검토 예시 30003493/1023 — 14일 실사용 있으면 HIGH, 없으면 사용 중단 추정으로 제외',
    sampleEntry && ((sampleEntry.recentUsage14 > 0 && sample?.alert.severity === 'HIGH') || (!(sampleEntry.recentUsage14 > 0) && !sample && common.isDiscontinuedCandidate(sampleEntry))),
    sampleEntry ? `14일 실사용 ${Math.round(sampleEntry.recentUsage14 ?? 0).toLocaleString()} → ${sample ? `${sample.alert.severity}: ${sample.alert.reason}` : '제외'}` : '자재 없음');

  // 독립 SELECT — 판정 코드를 거치지 않고 같은 규칙을 SQL 로 다시 쓴다. U = 3개월 실소진, U14 = 14일 전~어제 실소진, S = 가용재고
  const independentSql = (where) => `
    WITH usage AS (
      SELECT WERKS, MATNR,
        GREATEST(SUM(IF(BWART='261', ABS(IFNULL(ERFMG,0)), -ABS(IFNULL(ERFMG,0)))), 0) AS U,
        GREATEST(SUM(IF(BUDAT BETWEEN '${window.recentFrom}' AND '${window.recentTo}', IF(BWART='261', ABS(IFNULL(ERFMG,0)), -ABS(IFNULL(ERFMG,0))), 0)), 0) AS U14
      FROM \`harimfood-361004.harim_sap_bi.MM_MB51\`
      WHERE BWART IN ('261','262') AND BUDAT BETWEEN '${window.usageFrom}' AND '${window.today}' AND SUBSTR(MATNR,1,1) IN ('1','2','3')
      GROUP BY 1, 2
    ),
    stock AS (SELECT WERKS, MATNR, SUM(IFNULL(LABST,0)) AS S FROM \`harimfood-361004.harim_sap_bi.MM_MARD\` GROUP BY 1, 2),
    po AS (
      SELECT WERKS, MATNR, SUM(OPEN) AS P FROM (
        SELECT CAST(ANY_VALUE(WERKS) AS STRING) AS WERKS, CAST(ANY_VALUE(MATNR) AS STRING) AS MATNR, MIN(EINDT) AS EINDT,
          MAX(MENGE) - SUM(IF(BWART = 102, -IFNULL(MENGE_GR,0), IFNULL(MENGE_GR,0))) AS OPEN
        FROM \`harimfood-361004.harim_sap_bi.MM_ZMMR0020\` GROUP BY EBELN, EBELP
      ) WHERE OPEN > 0 AND EINDT >= ${Number(window.overdueCutoff)} GROUP BY 1, 2
    ),
    lt AS (SELECT CAST(WERKS AS STRING) AS WERKS, MATNR, MAX(IFNULL(PLIFZ,0)) AS L FROM \`harimfood-361004.harim_sap_bi.MM_ZMMR1140\` GROUP BY 1, 2)
    SELECT u.WERKS, u.MATNR
    FROM usage u
    LEFT JOIN stock s USING (WERKS, MATNR)
    LEFT JOIN po p USING (WERKS, MATNR)
    LEFT JOIN lt l USING (WERKS, MATNR)
    WHERE ${where}
  `;
  // ① 재고 0 · 14일 실소진 > 0 · 재고+PO < 리드타임(미등록 30일) 소요 → 전부 HIGH 경고여야 한다([HIGH]1 재발 방지)
  const mustHigh = unwrap(await runQuery(independentSql(
    `u.U > 0 AND u.U14 > 0 AND IFNULL(s.S, 0) <= 0 AND IFNULL(p.P, 0) < u.U / ${window.usageWindowDays} * IF(IFNULL(l.L,0) > 0, l.L, 30)`,
  )));
  const highKeys = new Set(fullShortages.filter((i) => i.alert.severity === 'HIGH').map((i) => `${i.entry.werks}|${i.entry.materialCode}`));
  const missing = mustHigh.filter((row) => !highKeys.has(`${row.WERKS}|${row.MATNR}`));
  check('독립 SELECT 「재고 0·14일 실소진>0·PO 부족」 전부 HIGH 경고에 포함', missing.length === 0,
    `독립 ${mustHigh.length}건 · 누락 ${missing.length}${missing.length ? ` (예 ${missing.slice(0, 3).map((r) => `${r.MATNR}/${r.WERKS}`).join(', ')})` : ''}`);
  // ② 재고 0 · 3개월 실소진 > 0 · 14일 실소진 = 0 → 사용 중단 추정 건수와 같고, 경고는 0 건이어야 한다
  const discontinued = unwrap(await runQuery(independentSql(`u.U > 0 AND u.U14 <= 0 AND IFNULL(s.S, 0) <= 0`)));
  const discontinuedKeys = new Set(discontinued.map((row) => `${row.WERKS}|${row.MATNR}`));
  const alertedDiscontinued = fullShortages.filter((i) => discontinuedKeys.has(`${i.entry.werks}|${i.entry.materialCode}`));
  check('독립 SELECT 「재고 0·3개월 실소진>0·14일 실소진 0」 = 사용 중단 추정 건수, 경고 0건',
    discontinued.length === exclusion.discontinuedCount && alertedDiscontinued.length === 0,
    `독립 ${discontinued.length} = 판정 ${exclusion.discontinuedCount} · 그중 경고 ${alertedDiscontinued.length}`);
  check('실소진 0 자재는 부족 경고 0건', fullShortages.every((item) => item.entry.dailyUsage > 0));
  check('재고 0 경고는 전부 14일 실사용 > 0', zeroStock.every((item) => item.entry.recentUsage14 > 0));
}

console.log('\n[9] 미납 SKU 수·주문행 수 = /delivery 경로');
{
  // /delivery(app/delivery/page.tsx): integratedArray 중 totalUnfulfilledQty > 0, 주문행 = unfulfilledOrders.length 합
  const deliveryItems = analysis.integratedArray.filter((item) => item.totalUnfulfilledQty > 0);
  const deliveryLines = sum(deliveryItems, (item) => item.unfulfilledOrders.length);
  const signalItems = [...signals.values()].filter((signal) => signal.backorderQty > 0);
  check('탭 미납 SKU 수 = /delivery 미납 품목 수', signalItems.length === deliveryItems.length, `${signalItems.length} = ${deliveryItems.length}`);
  check('탭 미납 주문행 수 = /delivery 「총 미납 주문 건수」', sum(signalItems, (s) => s.backorderOrderCount) === deliveryLines, `${deliveryLines}행`);
  const cmOf = createCmResolver(weekInput);
  for (const { cm, flow } of cmViews) {
    const items = deliveryItems.filter((item) => cmOf(item.code) === cm);
    const lines = sum(items, (item) => item.unfulfilledOrders.length);
    check(`${cm}: backorderCount·backorderLineCount = /delivery 경로`, flow.totals.backorderCount === items.length && flow.totals.backorderLineCount === lines,
      `${flow.totals.backorderCount}품목·${flow.totals.backorderLineCount}행 = ${items.length}품목·${lines}행`);
  }
}

console.log('\n[10] 노드 색 RISK = HIGH 경고 1건 이상 · 상한 30건 · latestPriceMonth');
{
  // 뷰 A 자재 노드: 전수 부족 경고로 독립 판정
  const highByNode = new Map();
  const anyByNode = new Map();
  fullShortages.forEach(({ alert }) => {
    anyByNode.set(alert.nodeId, (anyByNode.get(alert.nodeId) || 0) + 1);
    if (alert.severity === 'HIGH') highByNode.set(alert.nodeId, (highByNode.get(alert.nodeId) || 0) + 1);
  });
  const dispoOf = createDispoResolver(current, fgDispo);
  [...signals.values()].filter((s) => s.backorderQty > 0).forEach((signal) => {
    const nodeId = `plant:${skuSegmentOf(signal.code, dispoOf(signal.code), cmMapping).plant}`;
    anyByNode.set(nodeId, (anyByNode.get(nodeId) || 0) + 1);
    if (signal.maxDaysDelayed >= common.FLOW3D_BACKORDER_HIGH_DELAY_DAYS) highByNode.set(nodeId, (highByNode.get(nodeId) || 0) + 1);
  });
  const wrongRisk = plantMap.nodes.filter((node) => (node.health === 'RISK') !== ((highByNode.get(node.id) || 0) > 0));
  check('뷰 A: RISK ⇔ HIGH 경고 ≥ 1', wrongRisk.length === 0, wrongRisk.map((n) => `${n.id}:${n.health}`).join(',') || `RISK 노드 ${plantMap.nodes.filter((n) => n.health === 'RISK').length}`);
  const mediumOnly = plantMap.nodes.filter((node) => (anyByNode.get(node.id) || 0) > 0 && !(highByNode.get(node.id) || 0));
  check('MEDIUM 만 있는 노드는 RISK 아님·사유에 「중간 N건」', mediumOnly.every((node) => node.health !== 'RISK' && node.healthReason?.includes('중간')),
    mediumOnly.map((n) => `${n.id}: ${n.health} (${n.healthReason})`).join(' | ') || '(해당 없음)');
  const shown = new Map();
  plantMap.alerts.forEach((alert) => shown.set(alert.nodeId, (shown.get(alert.nodeId) || 0) + 1));
  check(`payload 경고는 노드당 ${common.FLOW3D_ALERTS_PER_NODE}건 이하`, [...shown.values()].every((n) => n <= common.FLOW3D_ALERTS_PER_NODE) && cmViews.every(({ flow }) => {
    const byNode = new Map();
    flow.alerts.forEach((a) => byNode.set(a.nodeId, (byNode.get(a.nodeId) || 0) + 1));
    return [...byNode.values()].every((n) => n <= common.FLOW3D_ALERTS_PER_NODE);
  }));
  const capped = plantMap.nodes.filter((node) => (anyByNode.get(node.id) || 0) > common.FLOW3D_ALERTS_PER_NODE);
  check('상한 걸린 노드는 사유에 전체 건수·「상위 30건 표시」', capped.every((node) => node.healthReason?.includes(`${anyByNode.get(node.id)}건(상위 ${common.FLOW3D_ALERTS_PER_NODE}건 표시)`)),
    capped.map((n) => `${n.id}: ${n.healthReason}`).join(' | '));
  const priceMonths = current.map((row) => row.price_month).filter((m) => /^\d{6}$/.test(String(m)));
  const expected = priceMonths.length ? priceMonths.reduce((a, b) => (b > a ? b : a)) : null;
  check('latestPriceMonth = 스냅샷 price_month 최댓값, 두 뷰 동일', plantMap.latestPriceMonth === (expected ?? plantMap.latestPriceMonth) &&
    cmViews.every(({ flow }) => flow.latestPriceMonth === plantMap.latestPriceMonth) && /^\d{6}$/.test(String(plantMap.latestPriceMonth)),
    `${plantMap.latestPriceMonth} (원가팀 현재 최신 ${prices.available ? prices.asOfMonth : '조회 불가'})`);
}

console.log('\n[참고] 뷰 B 경고·판정 기준');
{
  cmViews.forEach(({ cm, flow }) => {
    const high = flow.alerts.filter((a) => a.kind === 'MATERIAL_SHORTAGE' && a.severity === 'HIGH').length;
    console.log(`  ${cm}: 미납 ${flow.totals.backorderCount}품목·${flow.totals.backorderLineCount}행 · 자재 부족 ${flow.totals.shortageCount}건(payload HIGH ${high}) · 공장 ${flow.plants.join('·')} · 노드 ${flow.nodes.map((n) => `${n.id.split(':').slice(1).join(':')} ${n.health}`).join(' | ')}`);
  });
  cmViews[0].flow.criteria.items.forEach((item) => console.log(`  · ${item.label}: ${item.text}`));
}

console.log(failed === 0 ? '\n✅ 전부 통과' : `\n❌ ${failed}건 실패`);
process.exit(failed === 0 ? 0 : 1);
