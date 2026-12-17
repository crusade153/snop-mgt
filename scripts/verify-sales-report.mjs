/**
 * 매출 리포트 읽기 전용 검증
 *
 * 이 저장소에는 테스트 프레임워크가 없다. 대신 앱이 실제로 쓰는 순수 함수를 그대로 불러
 * 실데이터(BigQuery, SELECT 전용)로 돌려보고 불변식을 확인한다. **아무 것도 쓰지 않는다.**
 *
 *   node scripts/verify-sales-report.mjs
 *
 * 확인하는 것
 *   1. 기간 프리셋이 손계산과 맞는가
 *   2. 한 방 쿼리가 실제로 돌고 모든 kind 가 돌아오는가
 *   3. 차감후 매출액 = 총매출액 − 차감 (부호 분해가 어긋나지 않는가)
 *   4. 축을 바꿔도 합계가 같은가 (채널 합 = 브랜드 합 = 영업그룹 합 = 총계)
 *   5. 구성비 합이 100% 인가 (막대 길이의 근거)
 *   6. 월 추이의 합이 총계와 맞는가
 *   7. 전년 동기 구간이 겹칠 때도 집계가 깨지지 않는가
 *   8. 결과 크기가 캐시 항목 2MB 제한 안인가
 *   9. 제품 구분(완제품·상품·기타)을 쪼개도 합이 전체와 같은가
 *  10. 팀·채널 판정이 `/weekly` 와 같은 기준인가 (미분류가 새어 나오지 않는가)
 */

import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_URL = pathToFileURL(ROOT + '/').href;

// Next 런타임 밖에서 lib/ 모듈을 그대로 불러오기 위한 셰임 두 가지.
//  - '@/...' 별칭: tsconfig paths 가 안 먹으므로 프로젝트 루트로 직접 푼다.
//  - './query' 같은 확장자 없는 상대경로: TS 는 허용하지만 Node ESM 은 아니라 .ts 를 붙여 다시 시도한다.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
      const ROOT = ${JSON.stringify(ROOT_URL)};
      const EXTS = ['.ts', '.tsx', '/index.ts'];
      export async function resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('@/')) {
          const base = ROOT + specifier.slice(2);
          for (const ext of [...EXTS, '']) {
            try { return await nextResolve(base + ext, context); } catch {}
          }
        }
        try {
          return await nextResolve(specifier, context);
        } catch (error) {
          if (specifier.startsWith('.')) {
            for (const ext of EXTS) {
              try { return await nextResolve(specifier + ext, context); } catch {}
            }
          }
          throw error;
        }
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

const { BigQuery } = await import('@google-cloud/bigquery');
const {
  buildSalesReportQuery,
  buildSalesReportParams,
  buildSalesDispoMasterQuery,
  resolvePreset,
  previousYearRange,
  PRODUCT_ROW_LIMIT,
} = await import('@/lib/sales-report/query');
const { buildSalesBoard, salesQuantity, daySpan, shiftYmYear } = await import('@/lib/sales-report/board');
const { buildSalesMasterMaps, productScopeOfMaterial } = await import('@/lib/sales-report/segment');
// 채널 판정의 원천은 `/weekly` 와 같은 마스터 쿼리다(액션도 이 둘을 그대로 쓴다).
const { buildMaterialHierarchyQuery } = await import('@/lib/weekly/queries');

const BACKSLASH = String.fromCharCode(92);
const bigquery = new BigQuery({
  projectId: process.env.GOOGLE_PROJECT_ID,
  credentials: {
    client_email: process.env.GOOGLE_CLIENT_EMAIL,
    private_key: process.env.GOOGLE_PRIVATE_KEY.split(BACKSLASH + 'n').join('\n'),
  },
});

/**
 * BigQuery 오류 객체는 응답 스트림까지 통째로 던져서 콘솔이 수천 줄로 덮인다.
 * 검증 스크립트에서 필요한 것은 메시지 한 줄뿐이라 여기서 잘라낸다.
 */
async function query(sql, params) {
  try {
    const [rows] = await bigquery.query({ query: sql, params });
    return rows;
  } catch (error) {
    console.error(`\n❌ BigQuery 오류: ${error?.message ?? error}\n`);
    process.exit(1);
  }
}

let failed = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
};

/** 금액은 부동소수 합이라 원 단위 오차를 허용한다. */
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const eok = (won) => `${(won / 1e8).toFixed(1)}억`;

// ── 1. 기간 프리셋 손계산 ────────────────────────────────────
console.log('\n[1] 기간 프리셋');
{
  const today = new Date('2026-08-21T00:00:00Z');
  const y = resolvePreset('thisYear', today);
  check('올해 = 1/1 ~ 오늘', y.from === '2026-01-01' && y.to === '2026-08-21', `${y.from} ~ ${y.to}`);

  const last = resolvePreset('lastYear', today);
  check('작년 = 전년 1/1 ~ 12/31', last.from === '2025-01-01' && last.to === '2025-12-31', `${last.from} ~ ${last.to}`);

  const m3 = resolvePreset('m3', today);
  check('최근 3개월 = 90일 구간', daySpan(m3.from, m3.to) === 91, `${daySpan(m3.from, m3.to)}일`);

  const prev = previousYearRange('2026-03-01', '2026-03-31');
  check('전년 동기 = 정확히 1년 전', prev.from === '2025-03-01' && prev.to === '2025-03-31', `${prev.from} ~ ${prev.to}`);

  check('ym 12개월 시프트', shiftYmYear('202601', -1) === '202501', shiftYmYear('202601', -1));
}

// 팀·채널 판정 재료. 조회마다 같은 값이라 한 번만 읽어 돌려 쓴다.
const master = buildSalesMasterMaps(
  await query(buildSalesDispoMasterQuery()),
  await query(buildMaterialHierarchyQuery()),
);
console.log(`\n[0] 자재 마스터 — DISPO ${master.dispo.size.toLocaleString()}종 / 제품계층 LV2 ${master.lv2.size.toLocaleString()}종`);

// ── 2~6. 실데이터 한 방 쿼리 ────────────────────────────────
const params = { from: '2026-01-01', to: '2026-08-21', vtweg: 'ALL', channel: '', scope: 'ALL' };
console.log(`\n[2] 실데이터 조회 (${params.from} ~ ${params.to})`);

const started = Date.now();
const rows = await query(buildSalesReportQuery(), buildSalesReportParams(params));
console.log(`  · ${rows.length.toLocaleString()}행 / ${((Date.now() - started) / 1000).toFixed(1)}초`);

const kinds = new Set(rows.map((r) => r.kind));
for (const k of ['TOTAL_CUR', 'TOTAL_PREV', 'MONTH_CUR', 'MONTH_PREV', 'CHANNEL', 'BRAND', 'MATKL', 'VKGRP', 'CUSTOMER', 'PRODUCT']) {
  check(`kind ${k} 존재`, kinds.has(k));
}

const board = buildSalesBoard(rows, params, master);

// 집계 경로와 독립적으로 청구 전표 단위에서 환산한 합계와 대조한다.
{
  const [expected] = await query(`
    SELECT SUM(s.NETWR) AS net, SUM(s.FKLMG) AS qty,
      SUM(IF(s.MEINS = 'SIK', s.FKLMG, IF(m.UMREN_SIK > 0 AND m.UMREZ_SIK > 0,
        SAFE_DIVIDE(s.FKLMG * m.UMREN_SIK, m.UMREZ_SIK), NULL))) AS sik,
      SUM(IF(s.MEINS = 'BOX', s.FKLMG, IF(m.UMREN_BOX > 0 AND m.UMREZ_BOX > 0,
        SAFE_DIVIDE(s.FKLMG * m.UMREN_BOX, m.UMREZ_BOX), NULL))) AS boxes
    FROM \`harimfood-361004.harim_sap_bi.SD_SO\` s
    LEFT JOIN \`harimfood-361004.harim_sap_bi.SD_MARA\` m USING (MATNR, MEINS)
    WHERE FKDAT BETWEEN @curFrom AND @curTo
  `, { curFrom: params.from.replaceAll('-', ''), curTo: params.to.replaceAll('-', '') });
  const { SIK, BOX } = board.quantities;
  check('원장 매출액 및 기본수량 일치', near(board.kpi.net, expected.net) && Math.abs(board.kpi.qty - expected.qty) < 0.001);
  check('식 환산 합계', SIK.count > 0 && Math.abs(SIK.total - expected.sik) < 0.001, JSON.stringify(SIK));
  check('BOX 환산 합계', BOX.count > 0 && Math.abs(BOX.total - expected.boxes) < 0.001, JSON.stringify(BOX));
  const fallback = salesQuantity({ qty: 12, baseUnit: 'EA', SIK: null }, 'SIK');
  check('미환산 품목 기본단위 유지', fallback.value === 12 && fallback.unit === 'EA');
  const returned = salesQuantity({ qty: -2, baseUnit: 'EA', SIK: -10 }, 'SIK');
  check('반품 수량 부호 유지', returned.value === -10 && returned.unit === '식');
  check('매출 리포트 캐시 2MB 이하', Buffer.byteLength(JSON.stringify(board)) < 2 * 1024 * 1024);
}

console.log('\n[3] 차감후 매출액 부호 분해');
{
  const { net, gross, deduction } = board.kpi;
  check('차감후 매출액 = 총매출액 − 차감', near(net, gross - deduction), `${eok(net)} = ${eok(gross)} − ${eok(deduction)}`);
  check('차감 > 0 (반품·조정 전표가 실제로 있다)', deduction > 0, eok(deduction));
  check('총매출액 ≥ 차감후 매출액', gross >= net);
}

console.log('\n[4] 축을 바꿔도 합계가 같은가');
{
  const sum = (list) => list.reduce((acc, r) => acc + r.net, 0);
  const total = board.kpi.net;
  for (const [name, list] of Object.entries(board.ranks)) {
    check(`${name} 합 = 총계`, near(sum(list), total, 2), `${eok(sum(list))} vs ${eok(total)} (${list.length}개)`);
  }
}

console.log('\n[5] 구성비');
{
  for (const [name, list] of Object.entries(board.ranks)) {
    const total = list.reduce((acc, r) => acc + r.share, 0);
    check(`${name} 구성비 합 ≈ 100%`, Math.abs(total - 100) < 0.5, `${total.toFixed(2)}%`);
    check(`${name} 구성비에 음수 없음`, list.every((r) => r.share >= 0));
  }
}

console.log('\n[6] 월 추이');
{
  const sum = board.monthly.reduce((acc, m) => acc + m.net, 0);
  check('월별 합 = 총계', near(sum, board.kpi.net, 2), `${eok(sum)} vs ${eok(board.kpi.net)}`);
  check('당기 구간 밖의 달이 섞이지 않음', board.monthly.every((m) => m.ym >= '202601' && m.ym <= '202608'));
  check('전년 값이 붙었는가', board.monthly.filter((m) => m.prevNet !== null).length === board.monthly.length);
  console.log(
    '  · ' + board.monthly.map((m) => `${m.label} ${eok(m.net)}(전년 ${eok(m.prevNet ?? 0)})`).join(' / '),
  );
}

// ── 6.2 월 시작일이 아닌 기간 (부분월) ───────────────────────
// 이 리포트에서 실제로 틀렸던 지점이다. 넓은 구간에서 한 번에 월별로 묶으면 양끝의 부분월이
// 통째로 딸려 들어와 8/22~ 로 조회해도 8월 막대가 한 달치가 됐다.
// 월 시작일로만 검증하면 이 버그가 통과해 버리므로 일부러 22일부터 조회한다.
console.log('\n[6.2] 부분월 (월 시작일이 아닌 기간)');
{
  const partial = { from: '2025-08-22', to: '2026-08-21', vtweg: 'ALL', channel: '', scope: 'ALL' };
  const partialBoard = buildSalesBoard(
    await query(buildSalesReportQuery(), buildSalesReportParams(partial)),
    partial,
    master,
  );

  const monthSum = partialBoard.monthly.reduce((acc, m) => acc + m.net, 0);
  check('부분월 포함 월별 합 = 총계', near(monthSum, partialBoard.kpi.net, 2), `${eok(monthSum)} vs ${eok(partialBoard.kpi.net)}`);

  // 첫 달(2025-08)은 8/22~8/31 열흘치라 이웃한 온전한 달보다 확실히 작아야 한다.
  const first = partialBoard.monthly[0];
  const second = partialBoard.monthly[1];
  check('첫 부분월이 온전한 달보다 작다', first.net < second.net * 0.6, `${first.label} ${eok(first.net)} vs ${second.label} ${eok(second.net)}`);
  check('첫 달이 조회 시작월', first.ym === '202508', first.ym);

  // 전년 값도 같은 부분월이라야 비교가 성립한다.
  check('첫 부분월의 전년도 부분월', first.prevNet !== null && Math.abs(first.prevNet) < Math.abs(second.prevNet ?? 0) * 0.6,
    `전년 ${eok(first.prevNet ?? 0)} vs ${eok(second.prevNet ?? 0)}`);
}

// ── 6.5 제품 표가 자재코드로만 묶였는가 ──────────────────────
// 한 MATNR 에 이름이 여러 개 달려 있어(개명·「[미사용]」 별칭) 이름을 GROUP BY 에 넣으면
// 한 제품이 여러 줄로 쪼개진다. 표의 키가 중복되고 구성비도 조각나므로 여기서 막는다.
console.log('\n[6.5] 제품 표 중복');
{
  const codes = board.products.map((p) => p.matnr);
  check('자재코드가 유일한가', new Set(codes).size === codes.length, `${codes.length}행 / 고유 ${new Set(codes).size}개`);
  check('빈 코드 없음', codes.every((c) => c.length > 0));
  check('대표 이름이 붙었는가', board.products.every((p) => p.name.length > 0));

  const top = board.products[0];
  console.log(`  · 1위: ${top.matnr} ${top.name} — ${eok(top.net)} (${top.share.toFixed(1)}%)`);
}

// ── 7. 구간이 겹치는 장기 조회 ───────────────────────────────
console.log('\n[7] 전년 구간이 당기와 겹치는 경우 (2년치)');
{
  const wide = { from: '2024-06-01', to: '2026-08-21', vtweg: 'ALL', channel: '', scope: 'ALL' };
  const wideRows = await query(buildSalesReportQuery(), buildSalesReportParams(wide));
  const wideBoard = buildSalesBoard(wideRows, wide, master);
  const monthSum = wideBoard.monthly.reduce((acc, m) => acc + m.net, 0);

  check('겹쳐도 차감후 매출액 = 총매출액 − 차감', near(wideBoard.kpi.net, wideBoard.kpi.gross - wideBoard.kpi.deduction));
  check('겹쳐도 월별 합 = 총계', near(monthSum, wideBoard.kpi.net, 2), `${eok(monthSum)} vs ${eok(wideBoard.kpi.net)}`);
  check('월 축이 당기 구간만', wideBoard.monthly.every((m) => m.ym >= '202406' && m.ym <= '202608'));
  check('전년 동기 총계가 당기와 다름(겹쳐도 따로 집계됨)', wideBoard.kpi.prevNet !== wideBoard.kpi.net);
}

// ── 8. 캐시 크기 ────────────────────────────────────────────
console.log('\n[8] 캐시 항목 크기');
{
  const bytes = Buffer.byteLength(JSON.stringify(board), 'utf8');
  check('직렬화 결과 < 2MB', bytes < 2 * 1024 * 1024, `${(bytes / 1024).toFixed(0)}KB`);
  check(`제품 행 ≤ 상한 ${PRODUCT_ROW_LIMIT}`, board.products.length <= PRODUCT_ROW_LIMIT, `${board.products.length}행`);
}

// ── 9. 제품 구분 필터 ───────────────────────────────────────
// 완제품·상품·기타는 자재코드 대역으로 **겹치지 않게** 갈린다. 그러니 셋을 따로 조회해 더하면
// 전체 조회와 원 단위까지 같아야 한다. 어긋나면 SQL 의 대역 경계가 새고 있다는 뜻이다.
console.log('\n[9] 제품 구분(완제품·상품·기타)');
{
  const scopes = ['FERT', 'HAWA', 'ETC'];
  const boards = {};
  for (const scope of scopes) {
    const p = { ...params, scope };
    boards[scope] = buildSalesBoard(await query(buildSalesReportQuery(), buildSalesReportParams(p)), p, master);
  }

  const sum = scopes.reduce((acc, k) => acc + boards[k].kpi.net, 0);
  check('완제품 + 상품 + 기타 = 전체', near(sum, board.kpi.net, 2), `${eok(sum)} vs ${eok(board.kpi.net)}`);

  const qtySum = scopes.reduce((acc, k) => acc + boards[k].kpi.qty, 0);
  check('수량도 합이 같다', near(qtySum, board.kpi.qty, 2));

  for (const scope of scopes) {
    const rows = boards[scope].products;
    check(
      `${scope} 조회에 다른 구분이 섞이지 않음`,
      rows.every((r) => productScopeOfMaterial(r.matnr) === scope),
      `${rows.length}종 / ${eok(boards[scope].kpi.net)}`,
    );
  }

  // 셋으로 쪼갠 제품 종수의 합 = 전체 조회의 종수. 어느 대역도 빠지지 않았다는 확인이다.
  const itemSum = scopes.reduce((acc, k) => acc + boards[k].products.length, 0);
  check('제품 종수도 합이 같다', itemSum === board.products.length, `${itemSum}종 vs ${board.products.length}종`);
}

// ── 10. 팀 · 채널 판정 ──────────────────────────────────────
// 두 축은 SD_SO 에 없는 값이라 자재 마스터를 붙여 판정한다. 합계 불변식은 [4]·[5]가 이미 보므로
// 여기서는 **판정이 실제로 붙었는가**(미분류 금액이 새어 나오지 않는가)를 본다.
console.log('\n[10] 팀 · 채널 판정');
{
  const fertParams = { ...params, scope: 'FERT' };
  const fert = buildSalesBoard(
    await query(buildSalesReportQuery(), buildSalesReportParams(fertParams)),
    fertParams,
    master,
  );

  const positive = fert.products.reduce((acc, r) => acc + Math.max(r.net, 0), 0);
  const teamless = fert.products.filter((r) => r.cm === '미분류').reduce((acc, r) => acc + Math.max(r.net, 0), 0);
  const channelless = fert.products.filter((r) => r.channel === '미분류').reduce((acc, r) => acc + Math.max(r.net, 0), 0);

  // 완제품 대역은 자재마스터가 다 있어야 정상이다. 5%를 넘으면 마스터 조인이 깨진 것으로 본다.
  check('완제품 팀 미분류 < 5%', teamless / positive < 0.05, `${((teamless / positive) * 100).toFixed(2)}% (${eok(teamless)})`);
  check('완제품 채널 미분류 < 5%', channelless / positive < 0.05, `${((channelless / positive) * 100).toFixed(2)}% (${eok(channelless)})`);

  // 상품 대역은 DISPO 와 무관하게 무조건 `상품` 팀이다(자재코드 6 대역이 DISPO 보다 앞선다).
  const hawaParams = { ...params, scope: 'HAWA' };
  const hawa = buildSalesBoard(
    await query(buildSalesReportQuery(), buildSalesReportParams(hawaParams)),
    hawaParams,
    master,
  );
  check('상품 대역은 전부 팀 「상품」', hawa.products.every((r) => r.team === '상품'), `${hawa.products.length}종`);

  const teamRows = board.ranks.team;
  const channelRows = board.ranks.salesChannel;
  check('팀 축에 행이 있다', teamRows.length > 0, teamRows.map((r) => `${r.key} ${eok(r.net)}`).join(' / '));
  check('채널 축에 행이 있다', channelRows.length > 0, channelRows.map((r) => `${r.key} ${eok(r.net)}`).join(' / '));
  check('팀·채널 축은 전표 건수를 세지 않는다', [...teamRows, ...channelRows].every((r) => r.docs === 0));
}

console.log(failed === 0 ? '\n✅ 전부 통과\n' : `\n❌ ${failed}건 실패\n`);
process.exit(failed === 0 ? 0 : 1);
