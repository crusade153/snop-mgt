// app/flow-3d/page.tsx
// 재고 흐름 3D — 공장 적치·출고 맵(뷰 A) + CM 흐름·결품 관제(뷰 B).
// 계산은 lib/flow3d 순수 함수, 실행·캐시는 actions/flow3d-actions.ts 에 있고 여기서는 첫 화면 데이터만 넘긴다.
import FlowDashboard from '@/components/flow3d/flow-dashboard';
import Link from 'next/link';
import { getFlow3dCmFlow, getFlow3dPayload } from '@/actions/flow3d-actions';
import { FLOW3D_CMS, type Flow3dCm } from '@/types/flow3d';

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string | string[]; cm?: string | string[]; view?: string | string[] }> }) {
  const { week, cm, view } = await searchParams;
  const requestedCm: Flow3dCm = FLOW3D_CMS.find((option) => option === cm) ?? 'CM1';
  try {
    if (Array.isArray(week) || week === '') throw new Error('없는 주차입니다');
    const payload = await getFlow3dPayload(week, requestedCm);
    // 이전 캐시가 기본 주차로 응답한 경우에도 요청한 주차를 확인한다.
    if (week && !payload.weeks.includes(week)) throw new Error('없는 주차입니다');
    return <FlowDashboard initialData={payload} loadCmFlowAction={getFlow3dCmFlow} />;
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('없는 주차입니다')) throw error;
    const params = new URLSearchParams({ cm: requestedCm, view: view === 'cmFlow' ? 'cmFlow' : 'plantMap' });
    return (
      <section className="m-3 space-y-3 rounded-xl border border-slate-300 bg-white p-5 text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-white">
        <h1 className="text-xl font-bold">없는 주차입니다</h1>
        <Link href={`/flow-3d?${params}`} className="inline-flex rounded-md bg-blue-700 px-3 py-2 text-sm font-bold text-white">최신 마감 주차로 보기</Link>
      </section>
    );
  }
}
