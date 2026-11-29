# 재고 흐름 3D(`/flow-3d`) 작업 메모

2026-11-29 · Orca 오케스트레이션(Claude 코디네이터 + Claude 데이터 워커 + Codex 장면·에셋·검토 워커)으로 1차 완성.

## 지금 상태

| 영역 | 파일 | 비고 |
| --- | --- | --- |
| 계약 | `types/flow3d.ts` | 데이터·장면이 이 파일만 보고 따로 만든다. 바꿀 땐 양쪽 함께 |
| 데이터(순수 함수) | `lib/flow3d/*` | 판정·집계·criteria 문구. `'use server'` 밖이라 검증 스크립트가 직접 로드 |
| 실행·캐시 | `actions/flow3d-actions.ts` | `flow3d-v6-week/plant/cm-*` 세 갈래, gzip+base64 |
| 화면 | `app/flow-3d`, `components/flow3d/*` | 기본 = 2D 흐름판(산키·파이프라인), 「공장 조감도」 = three.js + GLB |
| 3D 에셋 | `public/models/*.glb`, `docs/flow3d-assets.md` | Blender MCP(Codex) 제작, Draco 없음(외부 디코더 의존 회피) |
| 검증 | `npm run verify:flow3d` | 71항목. /weekly(3그룹)·/materials·/delivery 와 원 단위 대조 |

확정된 판단(되돌리지 말 것):
- 창고 범위는 두 뷰 모두 **플랜트+물류+기타창고 3그룹**. /weekly 기본 화면(2그룹)보다 기타창고만큼 크다 — criteria 에 노출.
- 자재 단가 = 이동평균가(/materials), 완제품 단가 = 원가팀 기말재고 단가(/weekly). 두 기준이 다르다 — criteria 에 노출.
- 자재 부족 = **실소진(MB51 261-262) 3개월 일평균 × 리드타임**. 실소진 0 은 제외, **재고 0 자재는 최근 14일 실사용이 있을 때만** 판정(나머지는 「사용 중단·대체 추정」으로 따로 셈).
- 노드 빨강(RISK) = HIGH 경고 1건 이상. 노드당 경고는 금액 상위 30건만 싣고 전체 건수는 사유에 적는다.
- 미납 KPI 는 **품목 수**, 보조로 /delivery 단위의 **주문행 수**. 원천 실패는 0 이 아니라 null(「확인 불가」).
- 자재 금액은 /materials 와 같이 저장위치 전체(3000 포함). 3000 제외 규칙은 완제품 FBH 이중계상 방지용이라 자재엔 해당 없음.
- 반제품(4)·자사소재(5)는 금액 원천이 없어 노드로 그리지 않고 각주로만.

## 남은 일

### 🔴 보안
- [ ] **Supabase service_role 키 교체.** 로컬 설정 확인 중 키 전체가 작업 세션 출력에 노출됐다(외부 전송은 없음). 새 키 발급 → `.env.local`·Vercel 환경변수 교체 → 재배포. 영향이 적은 `sb_secret_...` 신규 키 권장(Legacy JWT 교체는 anon 키까지 바뀔 수 있음).

### 🟠 데이터 확인
- [ ] **2026-11-22 주차 재고가 주중(11-21 06:00 KST) 잠정값 그대로인지 확인.** 화면 적재 시각이 마감 전인데, 월요일 05:40 cron 이 `staleMidWeekCapture` 로 마감 재고로 바꿨어야 한다. `snop_weekly_inventory_snapshots` 의 그 주차 `created_at`/적재 시각과 Vercel cron 로그(`/api/cron/weekly-snapshot`)를 볼 것.
- [ ] **기존 페이징 버그 후보(이번 작업 범위 밖, 미수정).** `actions/weekly-actions.ts` `loadSnapshotRows`·`lib/bom/mart.ts` `fetchByCodes` 가 비유일 키로만 정렬한 채 `range()` 페이징 → 1000행 경계에서 행 중복·누락 가능. /weekly·/materials 숫자에 영향. 유일 키 보조 정렬 추가 + `verify:weekly`·`verify:bom` 으로 확인. `/flow-3d` 로더는 이미 복합 키 정렬(`lib/flow3d/loaders.ts`).
- [ ] 자재 부족 기준(리드타임 지평·14일 조건·HIGH/MEDIUM)을 구매·생산 쪽과 검토. 「사용 중단·대체 추정」 165품목, 「실소진 0 인데 BOM 소요 있음」 155품목은 기준정보 확인 대상.
- [ ] BOM 소요와 실소진이 크게 갈리는 자재(예: 30003429 즉석밥 용기 8.7배) — /materials BOM 소요 쪽 기존 문제(BOX 생산실적·로트 기준 의심).
- [ ] 반제품·자사소재 금액이 필요하면 MM_MARD 4·5 대역 원천과 단가 기준을 새로 정해야 한다(지금은 의도적으로 비움).
- [ ] `/delivery` 납품 쿼리는 `'use server'` 라 `verify-flow3d.mjs` 에 같은 식을 복제해 대조한다 — 유일한 비공유 경로. /delivery 판정을 바꾸면 여기도 같이.

### 🟡 화면·운영
- [ ] 운영(Vercel) 배포 후 실데이터로 한 번 더 확인 — 뷰 A·뷰 B(CM1~3)·조감도·모바일.
- [ ] CM 첫 조회가 BigQuery 집계로 20초 안팎. 필요하면 주간 cron 직후 `getFlow3dPayload` 를 CM 별로 한 번씩 불러 캐시를 데워 둔다.
- [ ] 모바일(390): 흐름판은 세로로 접히지만 **전역 상단 헤더가 가로로 넘친다**(공통 레이아웃 기존 문제). 3D 조감도는 모바일에서 비활성.
- [ ] 로컬 `.env.local` 에 `ENDING_INVENTORY_SUPABASE_URL`/`_ANON_KEY` 가 없어 dev 콘솔에 오류가 찍힌다(최신 단가월 폴백 경로, 화면은 스냅샷 값으로 정상). 로컬에서도 보려면 두 값 추가.
- [ ] 프로젝트 전체 `npm run lint` 의 기존 오류 97건·경고 30건(이번 변경 파일은 0건).
- [ ] `components/flow3d/__mock__.ts` 는 개발용 목업 — 화면에서 import 하지 않는다. 계약이 바뀌면 같이 맞출 것.

## 다시 돌릴 때
```bash
npx tsc --noEmit
npx eslint app/flow-3d components/flow3d lib/flow3d actions/flow3d-actions.ts types/flow3d.ts scripts/verify-flow3d.mjs
npm run verify:flow3d   # .env.local 에 SUPABASE_SERVICE_ROLE_KEY 필요(없으면 의도적으로 exit 1)
npm run build
```
판정·집계를 바꿨으면 `actions/flow3d-actions.ts` 의 캐시 키 버전(`flow3d-v6`)을 올린다.
