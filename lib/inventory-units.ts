export type InventoryUnitMode = 'BASE' | 'BOX' | 'SIK';

export const INVENTORY_UNIT_LABELS = { BASE: '기준', BOX: 'BOX', SIK: '식' } as const;
export const SIK_FALLBACK_TEXT = '식 환산비가 없는 품목은 기본 단위로 표시합니다.';

export interface InventoryQuantitySource {
  unit: string;
  umrezBox: number;
  sikPerBase?: number;
}

const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const baseNumber = new Intl.NumberFormat();

export function hasServingConversion(source: InventoryQuantitySource): boolean {
  const factor = source.sikPerBase;
  return source.unit === 'SIK' || source.unit === '식' ||
    (factor !== undefined && Number.isFinite(factor) && factor > 0);
}

/** 환산은 조회 결과를 바꾸지 않는 표시용 연산이다. */
export function inventoryQuantity(mode: InventoryUnitMode, source: InventoryQuantitySource) {
  const useServing = mode === 'SIK' && hasServingConversion(source);
  const useBox = mode === 'BOX';
  const boxSize = source.umrezBox > 0 ? source.umrezBox : 1;
  const factor = source.unit === 'SIK' || source.unit === '식' ? 1 : source.sikPerBase ?? 1;
  const unit = useServing ? INVENTORY_UNIT_LABELS.SIK : useBox ? 'BOX' : source.unit;

  const convert = (quantity: number | null | undefined) => {
    const value = quantity ?? 0;
    if (useServing) return value * factor;
    return useBox ? value / boxSize : value;
  };

  return {
    unit,
    convert,
    format: (quantity: number | null | undefined, whole = false) => {
      const formatter = useServing ? baseNumber : whole ? wholeNumber : useBox ? oneDecimal : baseNumber;
      return formatter.format(convert(quantity));
    },
    spreadsheet: (quantity: number | null | undefined, whole = false) => {
      const value = convert(quantity);
      return useBox ? Number(value.toFixed(whole ? 0 : 1)) : value;
    },
  };
}
