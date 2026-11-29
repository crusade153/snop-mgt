'use client';

import { OrbitControls } from '@react-three/drei/core/OrbitControls';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Component, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BufferGeometry, Color, DynamicDrawUsage, Float32BufferAttribute, InstancedMesh, Object3D, OrthographicCamera } from 'three';
import type { Flow3dNode, Flow3dPlantMap } from '@/types/flow3d';
import { countAlerts, plantOrder, scopeLabel } from './flow-board-data';
import { SeverityBadge } from './flow-diagram';
import { money } from './flow-format';
import { FlowModel, PalletModel } from './models';

type Point = [number, number, number];
type Display = { node: Flow3dNode; title: string; value: number; position: Point; color: string };
type SceneProps = { view: Flow3dPlantMap; selectedId?: string; dark: boolean; reducedMotion: boolean; onSelect: (id: string) => void; onUnavailable: () => void };

const palette = { material: '#21ae97', product: '#4797ef', ship: '#ed9038' };
const accent = { K1: '#168b8b', K2: '#397fda', K3: '#8c62c3', 기타: '#8594a8' };
const scopes = ['PLANT', 'LOGISTICS', 'OTHER'] as const;
const layerHeight = 0.46;

function organize(view: Flow3dPlantMap) {
  const byId = new Map(view.nodes.map((node) => [node.id, node]));
  const groups = plantOrder.flatMap((plant) => {
    const nodes = view.nodes.filter((node) => node.plant === plant);
    const factory = nodes.find((node) => node.kind === 'PLANT');
    const storage = nodes.filter((node) => node.kind === 'STORAGE');
    const materials = nodes.filter((node) => node.kind === 'MATERIAL_STAGE' && node.stockValue > 0);
    const edges = view.edges.filter((edge) => byId.get(edge.from)?.plant === plant);
    const shipped = edges.reduce((sum, edge) => edge.kind === 'SHIP' ? sum + edge.value : sum, 0);
    const produced = edges.reduce((sum, edge) => edge.kind === 'PRODUCE' ? sum + edge.value : sum, 0);
    const stock = factory?.stockValue ?? storage.reduce((sum, node) => sum + node.stockValue, 0);
    if (!stock && !storage.some((node) => node.stockValue > 0) && !materials.length && !shipped && !produced) return [];
    const nodeIds = new Set(nodes.map((node) => node.id));
    return [{ plant, factory, storage, materials, shipped, produced, stock, alerts: countAlerts(view.alerts.filter((warning) => nodeIds.has(warning.nodeId))) }];
  });
  const layouts = groups.map((group, index) => {
    const x = index * 18 - (groups.length - 1) * 9 - 2;
    const other = group.plant === '기타';
    const storage = group.storage.filter((node) => node.stockValue > 0);
    const compactStorage = group.factory ?? storage[0];
    const yards: Display[] = other && compactStorage && storage.length > 0 ? [{
      node: compactStorage, title: '기타창고', value: storage.reduce((sum, node) => sum + node.stockValue, 0),
      position: [x - 2, 0.25, -2.45], color: palette.product,
    }] : storage.map((node) => {
      const column = node.storageScope ? scopes.indexOf(node.storageScope) : 0;
      return { node, title: node.storageScope ? scopeLabel[node.storageScope] : node.label, value: node.stockValue, position: [x + (column - 1) * 4.1, 0, 2.9], color: palette.product };
    });
    const materials: Display[] = group.materials.map((node, i) => ({
      node, title: node.materialClass ?? node.label, value: node.stockValue, position: [x + 3 + i * 1.55, 0, -3.1], color: palette.material,
    }));
    return { ...group, x, yards, materialYards: materials };
  });
  const truckX = (layouts.at(-1)?.x ?? 0) + 8.6;
  const lines = layouts.filter((site) => site.shipped > 0).map((site, index) => ({
    start: [site.x + 4, 0.42, 4.9] as Point,
    end: [truckX, 0.56, 6.7] as Point,
    bend: 3 + index * 1.03,
    amount: site.shipped,
  }));
  return { sites: layouts, truckX, lines, width: Math.max(23, groups.length * 18 + 4) };
}
type SceneLayout = ReturnType<typeof organize>;

function Block({ at, size, color }: { at: Point; size: Point; color: string }) {
  return <mesh position={at}><boxGeometry args={size} /><meshStandardMaterial color={color} roughness={0.84} /></mesh>;
}

function SiteModels({ site, dark, onSelect, onHover }: {
  site: SceneLayout['sites'][number]; dark: boolean; onSelect: (id: string) => void; onHover: (item?: Display) => void;
}) {
  const { x, plant, factory, yards, materialYards } = site;
  const tint = accent[plant];
  const other = plant === '기타';
  const modelSize: Point = other ? [5, 1.65, 3.8] : [8.4, 3.8, 5.6];
  const modelAt: Point = [x - 2, 0.12, -3.25];
  const factoryItem = factory ? { node: factory, value: factory.stockValue, title: factory.label, position: modelAt, color: tint } : other ? yards[0] : undefined;
  return (
    <>
      <Block at={[x, 0.04, -0.7]} size={[other ? 13 : 15.8, 0.08, 12.4]} color={dark ? '#2c3d53' : '#c8d8e4'} />
      {factoryItem && factoryItem.value > 0 && (
        <group position={modelAt} rotation={[0, Math.PI, 0]}
          onPointerOver={(event) => { event.stopPropagation(); onHover(factoryItem); }}
          onPointerOut={() => onHover()}
          onClick={(event) => { event.stopPropagation(); onSelect(factoryItem.node.id); }}>
          <FlowModel name={other ? 'warehouse' : 'factory'} dimensions={modelSize} accent={tint}
            fallback={<Block at={[0, modelSize[1] / 2, 0]} size={modelSize} color={tint} />} />
        </group>
      )}
      {[...yards, ...materialYards].map((item) => (
        <group key={item.node.id} position={item.position}
          onPointerOver={(event) => { event.stopPropagation(); onHover(item); }}
          onPointerOut={() => onHover()}
          onClick={(event) => { event.stopPropagation(); onSelect(item.node.id); }}>
          {item.color === palette.product && !other ? (
            <group rotation={[0, Math.PI, 0]}>
              <FlowModel name="warehouse" dimensions={[3.55, 0.55, 3.85]} accent={tint}
                fallback={<Block at={[0, 0.13, 0]} size={[3.55, 0.24, 3.85]} color={dark ? '#637e96' : '#a9bbc7'} />} />
            </group>
          ) : item.color === palette.material && <Block at={[0, 0.12, 0]} size={[1.38, 0.18, 2.2]} color={dark ? '#446b72' : '#94bcb8'} />}
          <mesh position={[0, 1.68, 0]}>
            <boxGeometry args={item.color === palette.product ? [3.55, 3.25, 3.7] : [1.4, 3.25, 2.15]} />
            <meshBasicMaterial colorWrite={false} depthWrite={false} />
          </mesh>
        </group>
      ))}
    </>
  );
}

function PalletStacks({ sites }: { sites: SceneLayout['sites'] }) {
  const pallets = useMemo(() => {
    const zones = sites.flatMap((site) => [...site.yards, ...site.materialYards]);
    const maximum = Math.max(1, ...zones.map((zone) => zone.value));
    // 최대 10단 × 0.46m로 3.8m 공장 높이의 약 1.2배를 표시한다.
    return zones.flatMap((zone) => {
      const height = Math.max(1, Math.round(zone.value / maximum * 10));
      const [x, y, z] = zone.position;
      return Array.from({ length: height }, (_, index) => ({ color: zone.color, position: [x, y + 0.22 + (index + 0.5) * layerHeight, z + 0.24] as Point }));
    });
  }, [sites]);
  return pallets.length > 0 ? <PalletModel render={(geometry) => <PalletMesh geometry={geometry} pallets={pallets} />} /> : null;
}

function PalletMesh({ geometry, pallets }: { geometry?: BufferGeometry; pallets: { position: Point; color: string }[] }) {
  const ref = useRef<InstancedMesh>(null);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const transform = new Object3D();
    transform.scale.set(1.34, layerHeight * 0.96, 1.26);
    const color = new Color();
    pallets.forEach((pallet, index) => {
      transform.position.set(...pallet.position);
      transform.updateMatrix();
      mesh.setMatrixAt(index, transform.matrix);
      mesh.setColorAt(index, color.set(pallet.color));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [geometry, invalidate, pallets]);
  return (
    <instancedMesh ref={ref} args={[geometry, undefined, pallets.length]} raycast={() => null}>
      {!geometry && <boxGeometry args={[1, 1, 1]} />}
      <meshStandardMaterial roughness={0.8} />
    </instancedMesh>
  );
}

function pathAt(path: SceneLayout['lines'][number], t: number): Point {
  const { start, end } = path;
  const wave = Math.sin(Math.PI * t);
  return [start[0] + (end[0] - start[0]) * t, start[1] + wave * 0.75, start[2] + (end[2] - start[2]) * t + wave * path.bend];
}

function Shipments({ lines, reducedMotion }: { lines: SceneLayout['lines']; reducedMotion: boolean }) {
  const meshRef = useRef<InstancedMesh>(null);
  const data = useMemo(() => {
    const max = Math.max(1, ...lines.map((line) => line.amount));
    const paths = lines.map((line) => ({ ...line, density: Math.max(3, Math.round(line.amount / max * 24)), thickness: 0.09 + line.amount / max * 0.26 }));
    const points = paths.flatMap((path) => Array.from({ length: 24 }, (_, i) => [...pathAt(path, i / 24), ...pathAt(path, (i + 1) / 24)]).flat());
    return { paths, count: paths.reduce((sum, path) => sum + path.density, 0), points: new Float32BufferAttribute(points, 3), transform: new Object3D() };
  }, [lines]);
  useLayoutEffect(() => { meshRef.current?.instanceMatrix.setUsage(DynamicDrawUsage); }, [data]);
  useFrame(({ clock }) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    let index = 0;
    for (const path of data.paths) {
      data.transform.scale.set(path.thickness * 1.9, path.thickness, path.thickness);
      for (let i = 0; i < path.density; i++) {
        const t = (i / path.density + (reducedMotion ? 0 : clock.elapsedTime * 0.12)) % 1;
        data.transform.position.set(...pathAt(path, t));
        data.transform.updateMatrix();
        mesh.setMatrixAt(index++, data.transform.matrix);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
  if (!data.count) return null;
  return (
    <>
      <lineSegments raycast={() => null}><bufferGeometry><primitive object={data.points} attach="attributes-position" /></bufferGeometry><lineBasicMaterial color={palette.ship} transparent opacity={0.5} /></lineSegments>
      <instancedMesh ref={meshRef} args={[undefined, undefined, data.count]} frustumCulled={false} raycast={() => null}>
        <sphereGeometry args={[1, 6, 4]} /><meshBasicMaterial color={palette.ship} />
      </instancedMesh>
    </>
  );
}

function Camera({ width, onUnavailable }: { width: number; onUnavailable: () => void }) {
  const { get, size, gl, invalidate } = useThree();
  const zoom = Math.min(size.width / width, size.height / 20);
  useLayoutEffect(() => {
    const camera = get().camera as OrthographicCamera;
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    invalidate();
  }, [get, invalidate, zoom]);
  useEffect(() => {
    const canvas = gl.domElement;
    canvas.addEventListener('webglcontextlost', onUnavailable);
    return () => canvas.removeEventListener('webglcontextlost', onUnavailable);
  }, [gl, onUnavailable]);
  return <OrbitControls target={[0, 0.9, 1]} enablePan={false} minAzimuthAngle={0.09} maxAzimuthAngle={0.37} minPolarAngle={0.87} maxPolarAngle={1.13} minZoom={zoom * 0.84} maxZoom={zoom * 1.9} />;
}

function Unavailable({ onUnavailable }: { onUnavailable: () => void }) {
  useEffect(onUnavailable, [onUnavailable]);
  return null;
}

class SceneBoundary extends Component<{ children: ReactNode; onUnavailable: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Unavailable onUnavailable={this.props.onUnavailable} /> : this.props.children; }
}

export default function FlowScene({ view, selectedId, dark, reducedMotion, onSelect, onUnavailable }: SceneProps) {
  const layout = useMemo(() => organize(view), [view]);
  const [hover, setHover] = useState<Display>();
  const [supported] = useState(() => {
    try {
      const context = document.createElement('canvas').getContext('webgl2');
      context?.getExtension('WEBGL_lose_context')?.loseContext();
      return Boolean(context);
    } catch { return false; }
  });
  if (!supported) return <Unavailable onUnavailable={onUnavailable} />;
  if (!layout.sites.length) return <p className="rounded-xl border border-slate-300 p-5 text-sm dark:border-slate-700">표시할 공장과 창고가 없습니다.</p>;
  const background = dark ? '#172437' : '#e7eff5';
  const selectedNode = view.nodes.find((node) => node.id === selectedId && (node.kind === 'STORAGE' || node.kind === 'MATERIAL_STAGE') && node.stockValue > 0);
  const annotation = hover ?? (selectedNode ? { title: selectedNode.label, value: selectedNode.stockValue } : undefined);
  return (
    <section className="overflow-hidden rounded-xl border border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900" aria-label="공장 조감도">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 px-3 py-2 dark:border-slate-700">
        <h2 className="text-base font-bold">공장 조감도</h2>
        <p className="text-[13px] text-slate-700 dark:text-slate-300">드래그로 시점 조절 · 휠로 확대</p>
      </div>
      <div style={{ gridTemplateColumns: `repeat(${layout.sites.length}, minmax(0, 1fr))` }} className="grid gap-2 p-2 sm:px-4">
        {layout.sites.map((site) => (
          <button key={site.plant} type="button" disabled={!site.factory} onClick={() => { if (site.factory) onSelect(site.factory.id); }}
            aria-pressed={site.factory?.id === selectedId} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg border border-slate-300 px-2 py-2 text-left aria-pressed:border-blue-600 aria-pressed:bg-blue-50 dark:border-slate-600 dark:aria-pressed:border-blue-400 dark:aria-pressed:bg-blue-950">
            <strong className="text-sm">{site.plant === '기타' ? '기타창고' : site.plant}</strong>
            <span className="text-[15px] font-bold tabular-nums">재고 {money(site.stock)}</span>
            <span className="w-full text-[13px] text-slate-700 tabular-nums dark:text-slate-300">출고 {money(site.shipped)} · 생산 {money(site.produced)}</span>
            <SeverityBadge alerts={site.alerts} />
          </button>
        ))}
      </div>
      <div className="relative h-[clamp(255px,43vh,470px)]" style={{ background }}>
        <SceneBoundary onUnavailable={onUnavailable}>
          <Canvas orthographic camera={{ position: [10, 32, 54], near: 0.1, far: 180 }} dpr={[1, 1.6]} frameloop={reducedMotion ? 'demand' : 'always'}>
            <color attach="background" args={[background]} />
            <ambientLight intensity={1.45} />
            <directionalLight position={[-18, 29, 19]} intensity={2.2} />
            <Camera width={layout.width} onUnavailable={onUnavailable} />
            <gridHelper args={[126, 63, dark ? '#46566a' : '#adc1cf', dark ? '#29394c' : '#d0dee8']} />
            {layout.sites.map((site) => <SiteModels key={site.plant} site={site} dark={dark} onSelect={onSelect} onHover={setHover} />)}
            <PalletStacks sites={layout.sites} />
            {layout.lines.length > 0 && <group position={[layout.truckX, 0.09, 6.7]} rotation={[0, -Math.PI / 2, 0]}>
              <FlowModel name="truck" dimensions={[2.2, 2.35, 6]} accent={palette.ship} fallback={<Block at={[0, 1.02, 0]} size={[2.15, 2, 5.7]} color={palette.ship} />} />
            </group>}
            <Shipments lines={layout.lines} reducedMotion={reducedMotion} />
          </Canvas>
        </SceneBoundary>
        {annotation && <div role="status" className="pointer-events-none absolute right-3 bottom-3 rounded-lg border border-slate-500 bg-white px-3 py-2 text-[13px] text-slate-950 shadow-sm dark:bg-slate-950 dark:text-white"><strong>{annotation.title}</strong><span className="ml-2 tabular-nums">{money(annotation.value)}</span></div>}
      </div>
      <div className="flex flex-wrap gap-4 px-3 py-2 text-[13px] text-slate-700 dark:text-slate-300">
        {([['자재', palette.material], ['제품', palette.product], ['주간 출고', palette.ship]] as const).map(([label, color]) => (
          <span key={label} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" />{label}</span>
        ))}
      </div>
    </section>
  );
}
