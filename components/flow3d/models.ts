'use client';

import { useGLTF } from '@react-three/drei';
import { Component, createElement, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Box3, BufferGeometry, Mesh, MeshStandardMaterial, Vector3, type Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const paths = {
  factory: '/models/factory.glb',
  warehouse: '/models/warehouse.glb',
  pallet: '/models/pallet.glb',
  truck: '/models/truck.glb',
  conveyor: '/models/conveyor.glb',
} as const;

type ModelName = keyof typeof paths;
type Dimensions = [number, number, number];
const availability = new Map<ModelName, Promise<boolean>>();

function hasAsset(name: ModelName) {
  let pending = availability.get(name);
  if (!pending) {
    pending = fetch(paths[name], { method: 'HEAD', redirect: 'error' })
      .then((response) => response.ok && !response.headers.get('content-type')?.includes('text/html'))
      .catch(() => false);
    availability.set(name, pending);
  }
  return pending;
}

class ModelBoundary extends Component<{ fallback: ReactNode; children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function ModelSwitch({ name, fallback, children }: { name: ModelName; fallback: ReactNode; children?: ReactNode }) {
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void hasAsset(name).then((available) => {
      if (active && available) setReady(name);
    });
    return () => { active = false; };
  }, [name]);

  if (ready !== name) return fallback;
  return createElement(ModelBoundary, { key: name, fallback }, createElement(Suspense, { fallback }, children));
}

function LoadedModel({ name, dimensions, accent }: { name: Exclude<ModelName, 'pallet'>; dimensions: Dimensions; accent?: string }) {
  const { scene } = useGLTF(paths[name], false, false);
  const { object, center, size, materials } = useMemo(() => {
    const object = scene.clone(true);
    const materials = new Map<MeshStandardMaterial, MeshStandardMaterial>();
    object.traverse((part) => {
      if (!accent || !(part instanceof Mesh)) return;
      function replace(material: Material) {
        if (!(material instanceof MeshStandardMaterial) || material.name !== 'accent') return material;
        const existing = materials.get(material);
        if (existing) return existing;
        const copy = material.clone();
        copy.color.set(accent!);
        materials.set(material, copy);
        return copy;
      }
      part.material = Array.isArray(part.material) ? part.material.map(replace) : replace(part.material);
    });
    const box = new Box3().setFromObject(object);
    const center = box.getCenter(new Vector3());
    center.y = box.min.y;
    return { object, center, size: box.getSize(new Vector3()), materials };
  }, [scene, accent]);
  useEffect(() => () => { for (const material of materials.values()) material.dispose(); }, [materials]);
  return createElement(
    'group',
    { scale: dimensions.map((value, axis) => value / Math.max(0.001, size.getComponent(axis))) },
    createElement('group', { position: [-center.x, -center.y, -center.z], dispose: null }, createElement('primitive', { object })),
  );
}

export function FlowModel({ name, dimensions, fallback, accent }: {
  name: Exclude<ModelName, 'pallet'>;
  dimensions: Dimensions;
  fallback: ReactNode;
  accent?: string;
}) {
  return createElement(ModelSwitch, { name, fallback }, createElement(LoadedModel, { name, dimensions, accent }));
}

function LoadedPallet({ render }: { render: (geometry?: BufferGeometry) => ReactNode }) {
  const { scene } = useGLTF(paths.pallet, false, false);
  const geometry = useMemo(() => {
    const parts: BufferGeometry[] = [];
    scene.updateMatrixWorld(true);
    scene.traverse((part) => {
      if (!(part instanceof Mesh)) return;
      const copy = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
      for (const attribute of Object.keys(copy.attributes)) {
        if (attribute !== 'position') copy.deleteAttribute(attribute);
      }
      copy.applyMatrix4(part.matrixWorld);
      parts.push(copy);
    });
    const merged = parts.length ? mergeGeometries(parts) : null;
    for (const part of parts) part.dispose();
    if (!merged) return undefined;
    merged.computeBoundingBox();
    const bounds = merged.boundingBox!;
    const center = bounds.getCenter(new Vector3());
    const size = bounds.getSize(new Vector3());
    // 단위 상자로 맞춰 GLB도 기본 팔레트와 같은 InstancedMesh 배치와 색을 쓴다.
    merged.translate(-center.x, -center.y, -center.z);
    merged.scale(1 / Math.max(0.001, size.x), 1 / Math.max(0.001, size.y), 1 / Math.max(0.001, size.z));
    merged.computeVertexNormals();
    return merged;
  }, [scene]);
  useEffect(() => () => geometry?.dispose(), [geometry]);
  return render(geometry);
}

export function PalletModel({ render }: { render: (geometry?: BufferGeometry) => ReactNode }) {
  return createElement(ModelSwitch, { name: 'pallet', fallback: render() }, createElement(LoadedPallet, { render }));
}
