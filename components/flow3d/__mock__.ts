import type {
  Flow3dAlert, Flow3dCm, Flow3dCmFlow, Flow3dCriteria, Flow3dEdge, Flow3dMaterialClass, Flow3dNode, Flow3dPayload,
} from '@/types/flow3d';

const weeks = ['2026-11-22', '2026-11-15', '2026-11-08'];
const won = (eok: number) => Math.round(eok * 100_000_000);

type MockItem = [code: string, name: string, qty: number, unit: string, share: number, priceMonth?: string | null];

const frozen: MockItem[] = [
  ['50021103', 'The미식 육즙고기만두', 48_300, 'EA', 0.23],
  ['50023445', '푸디버디 한입 닭가슴살', 37_500, 'EA', 0.19],
  ['50021108', 'The미식 김치교자', 29_650, 'EA', 0.15, '2026-09'],
  ['50021711', 'The미식 통새우 군만두', 24_860, 'EA', 0.11],
  ['50023329', '하림 순살치킨', 18_230, 'EA', 0.08],
  ['50023615', '하림 멘보샤', 14_730, 'EA', 0.06],
  ['50023921', '하림 닭다리살 꼬치', 12_370, 'EA', 0.05],
  ['50024062', '푸디버디 치킨너겟', 10_100, 'EA', 0.04, '2026-08'],
  ['50024105', 'The미식 고추잡채만두', 9_250, 'EA', 0.035],
  ['50024413', '하림 바삭 닭강정', 7_340, 'EA', 0.027],
];

const materials: {
  label: Flow3dMaterialClass;
  value: number;
  flow: number;
  health: Flow3dNode['health'];
  reason?: string;
  missing: number;
  items: MockItem[];
}[] = [
  {
    label: '원재료', value: 9.46, flow: 5.42, health: 'RISK', reason: '일부 품목의 가용 재고가 소요량에 미달합니다.', missing: 2,
    items: [['10008124', '냉동 닭다리살', 14_200, 'KG', 0.44], ['10004102', '국산 양배추', 8_720, 'KG', 0.23, '2026-09'], ['10005339', '대파 다이스', 3_360, 'KG', 0.15]],
  },
  {
    label: '부재료', value: 3.64, flow: 2.18, health: 'NORMAL', missing: 0,
    items: [['20021036', '만두 양념 프리믹스', 4_620, 'KG', 0.42], ['20021938', '정제소금', 2_620, 'KG', 0.18]],
  },
  {
    label: '포장재', value: 4.81, flow: 1.56, health: 'RISK', reason: '예정 생산량 대비 가용 포장재가 부족합니다.', missing: 1,
    items: [['30019154', '육즙고기만두 외포장', 22_800, 'EA', 0.36], ['30019523', '냉동 제품 공용 트레이', 17_500, 'EA', 0.28, '2026-08']],
  },
  {
    label: '반제품', value: 6.72, flow: 3.27, health: 'SLOW', reason: '일부 품목의 재고 보유일수가 길어 소진이 필요합니다.', missing: 0,
    items: [['40081131', '교자 만두소', 6_600, 'KG', 0.39], ['40081148', '교자 만두피', 4_860, 'KG', 0.25]],
  },
  {
    label: '자사소재', value: 2.34, flow: 0.82, health: 'UNKNOWN', reason: '일평균 소진 이력이 없습니다.', missing: 3,
    items: [['50071243', '농축 닭육수', 5_220, 'KG', 0.63], ['50071246', '치킨 소스 베이스', 940, 'KG', 0, null]],
  },
];

const plantFixtures = [
  { plant: 'K1', group: '냉동·HMI', material: 26.97, product: [26.8, 12.5, 3.3], shipped: [5.7, 7.1, 0.9], production: 15.4, items: frozen },
  { plant: 'K2', group: '즉석밥', material: 16.2, product: [18.2, 7.4, 2.6], shipped: [4.7, 4.6, 0.4], production: 10.2, items: [
    ['50030810', 'The미식 백미밥 210g', 86_900, 'EA', 0.32],
    ['50030827', 'The미식 현미밥', 41_250, 'EA', 0.2],
    ['50030842', 'The미식 귀리쌀밥', 18_240, 'EA', 0.11, '2026-09'],
  ] },
  { plant: 'K3', group: '라면', material: 13.7, product: [16.5, 6.9, 2.2], shipped: [3.9, 4.4, 0.3], production: 8.9, items: [
    ['50042100', 'The미식 장인라면 얼큰한맛', 64_200, 'EA', 0.33],
    ['50042110', 'The미식 장인라면 담백한맛', 33_110, 'EA', 0.19],
    ['50042911', 'The미식 비빔면', 21_540, 'EA', 0.12],
  ] },
  { plant: '기타', group: '기타창고', material: 0, product: [0.18, 0, 0.94], shipped: [0, 0, 0.24], production: 0, items: [
    ['60003240', '보관 대기 상품', 4_300, 'EA', 0.41],
  ] },
] satisfies { plant: Flow3dNode['plant']; group: string; material: number; product: number[]; shipped: number[]; production: number; items: MockItem[] }[];

const scopes = [
  { key: 'PLANT', label: '플랜트' },
  { key: 'LOGISTICS', label: '물류 FBH' },
  { key: 'OTHER', label: '기타창고' },
] as const;

const cmProfiles: Record<Flow3dCm, {
  categories: Flow3dCmFlow['categories'];
  plants: Flow3dCmFlow['plants'];
  stock: number;
  shipped: number;
  inputFactor: number;
  productItems: MockItem[];
  materialItems?: MockItem[][];
}> = {
  CM1: { categories: ['냉동'], plants: ['K1'], stock: 34.72, shipped: 10.86, inputFactor: 1, productItems: frozen },
  CM2: {
    categories: ['HMI', '즉석밥'], plants: ['K1', 'K2'], stock: 42.15, shipped: 13.74, inputFactor: 0.82,
    productItems: [
      ...plantFixtures[1].items,
      ['50025105', 'The미식 소고기 장조림', 28_440, 'EA', 0.19],
      ['50025148', 'The미식 사골곰탕', 20_520, 'EA', 0.11, '2026-09'],
    ],
    materialItems: [
      [['10006110', '국산 백미', 26_400, 'KG', 0.51], ['10006728', '국산 현미', 9_580, 'KG', 0.21]],
      [['20024623', '즉석밥 정제수 베이스', 4_120, 'KG', 0.37]],
      [['30027180', '즉석밥 공용 용기', 58_400, 'EA', 0.44], ['30027923', '즉석밥 실링 필름', 31_700, 'EA', 0.26, '2026-09']],
      [['40022314', '장조림 배합육', 4_410, 'KG', 0.42]],
      [['50071562', '사골 육수 베이스', 3_360, 'KG', 0.41]],
    ],
  },
  CM3: {
    categories: ['라면'], plants: ['K3'], stock: 25.6, shipped: 8.64, inputFactor: 0.63, productItems: plantFixtures[2].items,
    materialItems: [
      [['10006149', '라면용 밀가루', 17_700, 'KG', 0.53], ['10007340', '팜유', 9_100, 'KG', 0.24]],
      [['20026482', '라면용 고춧가루', 3_240, 'KG', 0.48]],
      [['30030991', '장인라면 표준 외포장', 62_400, 'EA', 0.47]],
      [['40029551', '장인라면 표준 면', 6_310, 'KG', 0.45]],
      [['50072814', '장인라면 분말스프', 2_900, 'KG', 0.53, '2026-08']],
    ],
  },
};

const inventoryCriteria: Flow3dCriteria['items'] = [
  { label: '재고 및 단가', text: '재고금액은 원가팀 기말재고 단가에 재고수량을 곱해 집계합니다. 최신 마감월 단가가 없으면 과거 최대 6개월의 단가를 적용합니다. 단가가 없는 품목은 재고금액 합계에 포함하지 않습니다.' },
  { label: '주간 흐름', text: '주차는 월요일부터 일요일까지입니다. 생산투입은 SAP MB51 261−262, 생산입고는 101−102, 출하는 납품출고 기준입니다. 흐름 금액에 재고와 같은 단가를 적용합니다.' },
];

export function getMockFlow3dPayload(requestedWeek?: string, cm: Flow3dCm = 'CM1'): Flow3dPayload {
  const weekEnd = requestedWeek && weeks.includes(requestedWeek) ? requestedWeek : weeks[0];
  const index = weeks.indexOf(weekEnd);
  const factor = [1, 0.94, 1.08][index];
  const priorFactor = [0.94, 1.08, 1.03][index];
  const captured = new Date(`${weekEnd}T20:45:00.000Z`);
  const weekStart = new Date(captured);
  weekStart.setUTCDate(weekStart.getUTCDate() - 6);
  const capturedAt = captured.toISOString();
  const periodLabel = `${weekStart.toISOString().slice(0, 10)}~${weekEnd.slice(5)} (주간)`;

  function inventoryNode(
    fields: Pick<Flow3dNode, 'id' | 'kind' | 'label' | 'plant'> & Partial<Flow3dNode>,
    value: number,
    items: MockItem[],
  ): Flow3dNode {
    return {
      unpricedItemCount: 0,
      coverageDays: null,
      health: 'NORMAL',
      stockValue: won(value * factor),
      previousStockValue: won(value * priorFactor),
      topItems: items.map(([code, name, qty, unit, share, priceMonth = '2026-10']) => ({
        code, name, qty: Math.round(qty * factor), unit, coverageDays: null, priceMonth,
        value: won(value * factor * share),
      })),
      ...fields,
    };
  }

  const makeEdge = (kind: Flow3dEdge['kind'], from: string, to: string, value: number): Flow3dEdge => ({
    id: `${kind}:${from}:${to}`, kind, from, to, value: won(value * factor), periodLabel,
  });

  const mapNodes: Flow3dNode[] = [];
  const mapEdges: Flow3dEdge[] = [];
  for (const { plant, material, product, shipped, production, items } of plantFixtures) {
    const plantId = `plant:${plant}`;
    const shipId = `ship:${plant}`;
    const storageId = (scope: typeof scopes[number]['key']) => `storage:${plant}:${scope}`;
    mapNodes.push(inventoryNode({
      id: plantId, kind: 'PLANT', label: plant === '기타' ? '기타 구역' : `${plant} 공장`, plant, unpricedItemCount: plant === 'K1' ? 6 : 0,
    }, product.reduce((sum, amount) => sum + amount, 0), items));
    const profile = cmProfiles[plant === 'K2' ? 'CM2' : plant === 'K3' ? 'CM3' : 'CM1'];
    materials.forEach(({ label, flow, health, reason, items: materialItems }, index) => {
      const id = `mat:${plant}:${label}`;
      const stock = material * ([0.49, 0.23, 0.28][index] ?? 0);
      mapNodes.push(inventoryNode({
        id, kind: 'MATERIAL_STAGE', label: `${plant} ${label}`, plant, materialClass: label, previousStockValue: null,
        health: stock > 0 ? health : 'UNKNOWN', healthReason: stock > 0 ? reason : '금액 원천 없음',
      }, stock, stock > 0 ? profile.materialItems?.[index] ?? materialItems : []));
      if (stock > 0) mapEdges.push(makeEdge('CONSUME', id, plantId, flow * profile.inputFactor));
    });
    mapNodes.push(inventoryNode({ id: shipId, kind: 'SHIPMENT', label: `${plant} 출하`, plant, previousStockValue: null }, 0, []));
    scopes.forEach(({ key, label }, scopeIndex) => {
      const id = storageId(key);
      mapNodes.push(inventoryNode({
        id, kind: 'STORAGE', label: `${plant} ${label}`, plant, storageScope: key,
        unpricedItemCount: key === 'OTHER' && plant === 'K1' ? 2 : 0,
      }, product[scopeIndex], items.map(([code, name, qty, unit, share, month]) => [
        code, name, Math.round(qty * product[scopeIndex] / product[0]), unit, share, month,
      ])));
      mapEdges.push(makeEdge('SHIP', id, shipId, shipped[scopeIndex]));
    });
    mapEdges.push(
      makeEdge('PRODUCE', plantId, storageId('PLANT'), production),
      makeEdge('TRANSFER', storageId('PLANT'), storageId('LOGISTICS'), production * 0.36),
    );
  }
  const profile = cmProfiles[cm];
  const materialId = (label: Flow3dMaterialClass) => `mat:${cm}:${label}`;
  const cmMaterials = materials.map(({ label, value, health, reason, missing, items }, index) => {
    const plant = cm === 'CM2' && (label === '원재료' || label === '포장재') ? 'K2' : profile.plants[0];
    const hasMockShortage = label !== '포장재' || cm !== 'CM3';
    if (index > 2) return inventoryNode({
      id: materialId(label), kind: 'MATERIAL_STAGE', label, materialClass: label, plant,
      health: 'UNKNOWN', healthReason: '금액 원천 없음', previousStockValue: null,
    }, 0, []);
    return inventoryNode({
      id: materialId(label), kind: 'MATERIAL_STAGE', label, materialClass: label, plant,
      health: hasMockShortage ? health : 'NORMAL', healthReason: hasMockShortage ? reason : undefined,
      previousStockValue: null, unpricedItemCount: missing,
    }, value * profile.inputFactor, profile.materialItems?.[index] ?? items);
  });
  const cmProduct = inventoryNode({
    id: `fg:${cm}`, kind: 'PRODUCT_STAGE', label: `${cm} 완제품`, plant: profile.plants.at(-1)!, coverageDays: 18.2,
    health: 'RISK', healthReason: '확정 납기 내 출고되지 않은 주문이 있습니다.', unpricedItemCount: 2,
  }, profile.stock, profile.productItems);
  const cmShip = inventoryNode({ id: `ship:${cm}`, kind: 'SHIPMENT', label: `${cm} 출하`, plant: profile.plants.at(-1)!, previousStockValue: null }, 0, []);
  const alert = (
    id: string, nodeId: string, kind: Flow3dAlert['kind'], code: string, name: string, qty: number, unit: string,
    value: number | null, reason: string, severity: Flow3dAlert['severity'],
  ): Flow3dAlert => ({
    id, nodeId, kind, code, name, qty: Math.round(qty * factor), unit,
    value: value === null ? null : won(value * factor), reason, severity,
  });
  function itemAlert(id: string, node: Flow3dNode, itemIndex: number, qty: number, value: number, reason: string, severity: Flow3dAlert['severity']) {
    const item = node.topItems[itemIndex];
    return alert(
      id, node.id, node.kind === 'PRODUCT_STAGE' ? 'BACKORDER' : 'MATERIAL_SHORTAGE',
      item.code, item.name, qty * profile.inputFactor, item.unit, value * profile.inputFactor, reason, severity,
    );
  }
  const alerts = [
    itemAlert('material-1', cmMaterials[0], 0, 2_450, 0.38, '소요 30일분 대비 재고 12일분이며 미입고 발주가 없습니다.', 'HIGH'),
    ...(cm !== 'CM3' ? [itemAlert('material-2', cmMaterials[2], 0, 8_400, 0.14, '다음 주 예정 생산분을 충당할 외포장 수량이 부족합니다.', 'HIGH')] : []),
    ...(cm === 'CM1' ? [itemAlert('material-3', cmMaterials[0], 1, 820, 0.02, '발주 입고 예정일이 다음 생산 투입일 이후입니다.', 'MEDIUM')] : []),
    itemAlert('product-1', cmProduct, 0, 1_240, 0.08, '확정 납품요청일을 넘긴 주문 잔량입니다.', 'HIGH'),
    ...(cm === 'CM1' ? [itemAlert('product-2', cmProduct, 2, 630, 0.04, '요청일 내 일부 수량만 출고됐습니다.', 'MEDIUM')] : []),
  ];
  const mapAlerts = [
    alert('plant-k1-material', 'mat:K1:원재료', 'MATERIAL_SHORTAGE', '10008124', '냉동 닭다리살', 2_450, 'KG', 0.38, '가용 재고가 예정 소요량에 미달합니다.', 'HIGH'),
    alert('plant-k1-product', 'plant:K1', 'BACKORDER', '50021103', 'The미식 육즙고기만두', 1_240, 'EA', 0.08, '확정 납품요청일을 넘긴 주문 잔량입니다.', 'MEDIUM'),
  ];

  return {
    weeks, generatedAt: capturedAt,
    plantMap: {
      view: 'PLANT_MAP', weekEnd, capturedAt, latestPriceMonth: '202610', nodes: mapNodes, edges: mapEdges, alerts: mapAlerts,
      totals: {
        productStockValue: mapNodes.filter((node) => node.kind === 'STORAGE').reduce((total, node) => total + node.stockValue, 0),
        materialStockValue: mapNodes.filter((node) => node.kind === 'MATERIAL_STAGE').reduce((total, node) => total + node.stockValue, 0),
        shippedValue: mapEdges.filter((edge) => edge.kind === 'SHIP').reduce((total, edge) => total + edge.value, 0),
        producedValue: mapEdges.filter((edge) => edge.kind === 'PRODUCE').reduce((total, edge) => total + edge.value, 0),
      },
      criteria: { items: [
        ...inventoryCriteria,
        { label: '창고 그룹', text: '플랜트·물류(FBH)·기타창고로 구분합니다. 물류 중복을 피하기 위해 SAP 저장위치 3000을 집계에서 제외합니다.' },
      ] },
    },
    cmFlow: {
      view: 'CM_FLOW', cm, categories: profile.categories, plants: profile.plants, weekEnd, capturedAt, latestPriceMonth: '202610',
      nodes: [...cmMaterials, cmProduct, cmShip],
      edges: [
        ...materials.slice(0, 3).map(({ label, flow }) => makeEdge('CONSUME', materialId(label), cmProduct.id, flow * profile.inputFactor)),
        makeEdge('SHIP', cmProduct.id, cmShip.id, profile.shipped),
      ],
      alerts,
      totals: {
        productStockValue: cmProduct.stockValue,
        materialStockValue: cmMaterials.reduce((total, node) => total + node.stockValue, 0),
        shippedValue: won(profile.shipped * factor),
        backorderCount: cm === 'CM1' ? 26 : alerts.filter((entry) => entry.kind === 'BACKORDER').length,
        backorderLineCount: cm === 'CM1' ? 121 : 8,
        shortageCount: cm === 'CM1' ? 55 : alerts.filter((entry) => entry.kind === 'MATERIAL_SHORTAGE').length,
      },
      criteria: { items: [
        ...inventoryCriteria,
        { label: '부족 위험', text: '가용 재고와 소요일 전까지 입고 예정인 발주량을 기준 소요량과 대조합니다. 부족분은 품목 기준단위로 표시합니다.' },
        { label: '미납', text: '확정 납품요청일까지 출고되지 않은 주문 잔량을 품목별로 표시합니다. 완제품 미납은 미납 리스트와 같은 기준입니다.' },
      ] },
    },
  };
}
