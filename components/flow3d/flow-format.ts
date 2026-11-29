import type { Flow3dNode } from '@/types/flow3d';

const amount = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const flowAmount = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
export const count = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
const dateTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function money(value: number) {
  return `${amount.format(value / 100_000_000)}억 원`;
}

export function flowMoney(value: number) {
  return `${flowAmount.format(value / 100_000_000)}억 원`;
}

export function weekChange({ stockValue, previousStockValue }: Flow3dNode) {
  if (previousStockValue === null) return '전주 比 —';
  const delta = stockValue - previousStockValue;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  const percent = previousStockValue ? ` (${sign}${count.format(Math.abs(delta / previousStockValue) * 100)}%)` : '';
  return `전주 比 ${sign}${money(Math.abs(delta))}${percent}`;
}

export function captureTime(value: string | null) {
  if (!value) return '적재 정보 없음';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '적재 정보 없음' : `적재 ${dateTime.format(date)} KST`;
}

export function priceMonthLabel(value: string | null, latest: string | null) {
  if (!value) return '단가없음';
  const month = value.replace('-', '');
  return latest && month !== latest.replace('-', '') ? `과거월 단가 ${month}` : `단가 ${month}`;
}
