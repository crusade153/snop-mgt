import * as XLSX from 'xlsx';
import { INVENTORY_STOCK_TYPE_LABELS } from '@/lib/inventory-classification';
import {
  INVENTORY_BOARD_BUCKET_LABELS,
  INVENTORY_BOARD_STATUS_LABELS,
  INVENTORY_STATUS_ORDER,
  type InventoryBoardBatchRow,
  type InventoryBoardBuckets,
  type InventoryBoardItemRow,
} from '@/lib/inventory-board';
import { inventoryQuantity, type InventoryUnitMode } from '@/lib/inventory-units';
import type { PriceSource } from '@/lib/ending-inventory-price';

type ExcelRow = Record<string, string | number | null>;
const buckets = Object.entries(INVENTORY_BOARD_BUCKET_LABELS) as [keyof InventoryBoardBuckets, string][];

function describePriceSource(source: PriceSource, priceLabel: string) {
  if (source === 'ENDING_INVENTORY') return priceLabel;
  if (source === 'CURRENT_MONTH') return '당월생산';
  return '단가없음';
}

export function createInventoryWorkbook(
  items: InventoryBoardItemRow[],
  batches: InventoryBoardBatchRow[],
  { mode, priceLabel, quantityMode, showQualityColumn }: {
    mode: InventoryUnitMode;
    priceLabel: string;
    quantityMode: boolean;
    showQualityColumn: boolean;
  }
) {
  const conversions = new Map(items.map((item) => [item.code, inventoryQuantity(mode, item)]));
  const itemSheet = items.map((item) => {
    const { unit, spreadsheet } = conversions.get(item.code) ?? inventoryQuantity(mode, item);
    const row: ExcelRow = {
      '제품명': item.name,
      '코드': item.code,
      '재고구분': item.stockTypes.map((type) => INVENTORY_STOCK_TYPE_LABELS[type]).join(', '),
      'DISPO': item.dispoCodes.join(', '),
      '생산라인': item.productionLines.join(', '),
      '단위': unit,
      'ADS(30)': spreadsheet(item.ads30, true),
      'ADS(60)': spreadsheet(item.ads60, true),
      'ADS(90)': spreadsheet(item.ads90, true),
      'ADS(60) 판매출고분': spreadsheet(item.ads60 - item.usageAds60, true),
      'ADS(60) 생산투입분': spreadsheet(item.usageAds60, true),
      '생산계획(기준일)': spreadsheet(item.targetDatePlan),
    };

    if (showQualityColumn) row['품질재고'] = spreadsheet(item.qualityStock);

    const priced = item.priceSource === 'ENDING_INVENTORY';
    row['가용재고'] = spreadsheet(item.usableStock);
    row['폐기재고'] = spreadsheet(item.wasteStock);
    row['재고금액(원)'] = priced ? Math.round(item.stockValue) : null;
    row['단가구분'] = describePriceSource(item.priceSource, priceLabel);
    row['회전일(90)'] = item.ads90 > 0 && item.turnoverDays < 90000 ? Math.round(item.turnoverDays) : null;
    row['최단잔여일'] = item.minRemainDays;

    for (const status of INVENTORY_STATUS_ORDER) {
      row[`${INVENTORY_BOARD_STATUS_LABELS[status]}재고`] = spreadsheet(item.statusQty[status]);
    }
    for (const [key, label] of buckets) {
      row[label] = spreadsheet(item.buckets[key]);
      row[`${label} 금액(원)`] = priced ? Math.round(item.bucketValues[key]) : null;
    }
    return row;
  });

  const batchSheet = batches.map((row, idx) => {
    const qty = conversions.get(row.code) ?? inventoryQuantity(mode, row);
    const record: ExcelRow = {
      'No': idx + 1,
      '상태': INVENTORY_BOARD_STATUS_LABELS[row.status],
      '제품명': row.name,
      '코드': row.code,
      '재고구분': INVENTORY_STOCK_TYPE_LABELS[row.stockType],
      'DISPO': row.dispo || '',
      '생산라인': row.productionLine || '',
      '단위': qty.unit,
      '재고수량': qty.spreadsheet(row.quantity),
      '재고금액(원)': row.priceSource === 'ENDING_INVENTORY' ? Math.round(row.stockValue) : null,
      '단가구분': describePriceSource(row.priceSource, priceLabel),
      '보관처': row.source === 'FBH' ? '물류센터(FBH)' : '플랜트',
    };
    if (quantityMode) record['위치정보'] = row.location === '-' ? '' : row.location;
    record['소비기한'] = row.expirationDateStr;
    record['잔여일수'] = row.remainDays;
    record['잔여율(%)'] = row.remainRate !== null ? Number(row.remainRate.toFixed(1)) : null;
    return record;
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(itemSheet), '품목요약');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(batchSheet), '배치상세');
  return workbook;
}

export { writeFile as downloadInventoryWorkbook } from 'xlsx';
