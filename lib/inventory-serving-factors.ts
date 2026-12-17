import { unstable_cache } from 'next/cache';
import bigqueryClient from '@/lib/bigquery';

type ServingFactors = Record<string, { unit: string; sikPerBase: number }>;

const getCachedServingFactors = unstable_cache(
  async (): Promise<ServingFactors> => {
    // SAP 기준: UMREZ_SIK 기본 단위 = UMREN_SIK 식.
    const [rows] = await bigqueryClient.query({
      query: `
        SELECT MATNR, MEINS, SAFE_DIVIDE(UMREN_SIK, UMREZ_SIK) AS SIK_PER_BASE
        FROM \`harimfood-361004.harim_sap_bi.SD_MARA\`
        WHERE MATNR BETWEEN '50000000' AND '69999999'
          AND UMREZ_SIK > 0 AND UMREN_SIK > 0
      `,
    });

    const factors: ServingFactors = {};
    for (const row of rows) {
      factors[row.MATNR] = { unit: row.MEINS, sikPerBase: Number(row.SIK_PER_BASE) };
    }
    return factors;
  },
  ['inventory-sap-serving-factors-v1'],
  { revalidate: 600, tags: ['report-data'] },
);

export async function getInventoryServingFactors() {
  try {
    return await getCachedServingFactors();
  } catch (error) {
    console.warn('식 환산비 조회 실패:', error);
    return null;
  }
}
