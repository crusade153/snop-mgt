import type { Flow3dAlert, Flow3dNode, Flow3dPlantMap, Flow3dCmFlow } from '@/types/flow3d';

export const plantOrder: Flow3dNode['plant'][] = ['K1', 'K2', 'K3', '기타'];
const classOrder = ['원재료', '부재료', '포장재', '반제품', '자사소재'];
const pricedClasses = classOrder.slice(0, 3);
const scopeOrder = ['PLANT', 'LOGISTICS', 'OTHER'];
export const scopeLabel: Record<NonNullable<Flow3dNode['storageScope']>, string> = {
  PLANT: '플랜트', LOGISTICS: '물류 FBH', OTHER: '기타창고',
};

export const flowStyle = {
  consume: { label: '생산투입', color: '#149581' },
  storage: { label: '재고 적치', color: '#4c7de0' },
  ship: { label: '주간 출고', color: '#d38333' },
};
export type Band = { from: string; to: string; value: number; kind: keyof typeof flowStyle };
export type BoardNode = {
  node: Flow3dNode;
  title: string;
  value: number;
  alerts: AlertCount;
};
export type Lane = {
  key: string;
  title?: string;
  columns: { title: string; nodes: BoardNode[] }[];
  bands: Band[][];
};
type AlertCount = { high: number; medium: number };
const noAlerts = { high: 0, medium: 0 };

export function countAlerts(alerts: Flow3dAlert[]): AlertCount {
  let high = 0;
  let medium = 0;
  for (const alert of alerts) {
    if (alert.severity === 'HIGH') high++;
    else medium++;
  }
  return { high, medium };
}

export function shipmentValue(view: Flow3dPlantMap | Flow3dCmFlow, id: string) {
  return view.edges.reduce((total, edge) => edge.kind === 'SHIP' && edge.to === id ? total + edge.value : total, 0);
}

function bySource(bands: Band[], nodes: BoardNode[]) {
  const rank = new Map(nodes.map(({ node }, index) => [node.id, index]));
  return bands.sort((a, b) => (rank.get(a.from) ?? 0) - (rank.get(b.from) ?? 0));
}

function graph(view: Flow3dPlantMap | Flow3dCmFlow) {
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  const alerts = new Map<string, AlertCount>();
  for (const alert of view.alerts) {
    const tally = alerts.get(alert.nodeId) ?? { high: 0, medium: 0 };
    if (alert.severity === 'HIGH') tally.high++;
    else tally.medium++;
    alerts.set(alert.nodeId, tally);
  }
  function card(node: Flow3dNode, title = node.label, value = node.stockValue): BoardNode {
    return { node, title, value, alerts: alerts.get(node.id) ?? noAlerts };
  }
  function bands(kind: 'consume' | 'ship', from: BoardNode[], to: BoardNode[]) {
    const sources = new Set(from.map(({ node }) => node.id));
    const targets = new Set(to.map(({ node }) => node.id));
    const edgeKind = kind === 'consume' ? 'CONSUME' : 'SHIP';
    const totals = new Map<string, Band>();
    for (const edge of view.edges) {
      if (edge.kind !== edgeKind || edge.value <= 0 || !sources.has(edge.from) || !targets.has(edge.to)) continue;
      const key = `${edge.from}\0${edge.to}`;
      const previous = totals.get(key);
      totals.set(key, { from: edge.from, to: edge.to, value: edge.value + (previous?.value ?? 0), kind });
    }
    return bySource([...totals.values()], from);
  }
  return { byId, card, bands };
}

export const mapColumns = ['자재', '공장', '창고 그룹', '출고'];
export const cmColumns = ['자재', '완제품', '출고'];

export function plantLanes(view: Flow3dPlantMap): Lane[] {
  const { byId, card, bands } = graph(view);
  return plantOrder.flatMap((plant) => {
    const nodes = view.nodes.filter((node) => node.plant === plant);
    const factory = nodes.find((node) => node.kind === 'PLANT');
    const material = nodes.filter((node) => node.kind === 'MATERIAL_STAGE' && pricedClasses.includes(node.materialClass ?? ''))
      .sort((a, b) => classOrder.indexOf(a.materialClass ?? '') - classOrder.indexOf(b.materialClass ?? ''))
      .map((node) => card(node, node.materialClass));
    const storage = nodes.filter((node) => node.kind === 'STORAGE')
      .sort((a, b) => scopeOrder.indexOf(a.storageScope ?? '') - scopeOrder.indexOf(b.storageScope ?? ''))
      .map((node) => card(node, node.storageScope ? scopeLabel[node.storageScope] : node.label));
    const storageIds = new Set(storage.map(({ node }) => node.id));
    const shipAmounts = new Map<string, number>();
    for (const edge of view.edges) {
      if (edge.kind === 'SHIP' && storageIds.has(edge.from)) shipAmounts.set(edge.to, (shipAmounts.get(edge.to) ?? 0) + edge.value);
    }
    const ships = new Set([...nodes.filter((node) => node.kind === 'SHIPMENT').map((node) => node.id), ...shipAmounts.keys()]);
    const shipped = [...ships].flatMap((id) => {
      const node = byId.get(id);
      return node ? [card(node, '주간 출고', shipAmounts.get(id) ?? 0)] : [];
    });
    const factoryCards = factory ? [card(factory)] : [];
    if (!factory && !material.length && !storage.length && !shipped.length) return [];
    return [{
      key: plant, title: plant,
      columns: [material, factoryCards, storage, shipped].map((entries, index) => ({ title: mapColumns[index], nodes: entries })),
      bands: [
        bands('consume', material, factoryCards),
        factory ? storage.flatMap(({ node, value }): Band[] => value > 0 ? [{ from: factory.id, to: node.id, value, kind: 'storage' }] : []) : [],
        bands('ship', storage, shipped),
      ],
    }];
  });
}

export function cmLane(view: Flow3dCmFlow): Lane {
  const { card, bands } = graph(view);
  const material = view.nodes
    .filter((node) => node.kind === 'MATERIAL_STAGE' && (pricedClasses.includes(node.materialClass ?? '') || node.stockValue > 0))
    .sort((a, b) => classOrder.indexOf(a.materialClass ?? '') - classOrder.indexOf(b.materialClass ?? ''))
    .map((node) => card(node, node.materialClass));
  const product = view.nodes.filter((node) => node.kind === 'PRODUCT_STAGE').map((node) => card(node));
  const shipped = view.nodes.filter((node) => node.kind === 'SHIPMENT').map((node) => card(node, '주간 출고', shipmentValue(view, node.id)));
  return {
    key: view.cm,
    columns: [material, product, shipped].map((nodes, index) => ({ title: cmColumns[index], nodes })),
    bands: [bands('consume', material, product), bands('ship', product, shipped)],
  };
}

export function boardScales(lanes: Lane[]) {
  let nodeMaximum = 1;
  let bandMaximum = 1;
  for (const lane of lanes) {
    for (const column of lane.columns) for (const node of column.nodes) nodeMaximum = Math.max(nodeMaximum, node.value);
    for (const group of lane.bands) for (const band of group) bandMaximum = Math.max(bandMaximum, band.value);
  }
  return { nodeMaximum, bandMaximum };
}
