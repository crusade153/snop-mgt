# 재고 흐름 3D 에셋

`/flow-3d`에서 사용하는 로우폴리 GLB 5종이다. 메시 데이터는 비압축으로 저장되어 사내망에서도 외부 Draco 디코더를 불러올 필요 없이 로드할 수 있다. 치수는 내보낸 glTF 좌표계의 너비 X × 높이 Y × 깊이 Z 순서이며 단위는 m다.

| GLB | 치수 (m) | 삼각형 | 용량 (B) | 머티리얼 슬롯 | 피벗 (X, Y, Z) | 미리보기 PNG |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `public/models/factory.glb` | 14.00 × 5.76 × 10.00 | 1,016 | 56,348 | `body`, `roof`, `accent` | 바닥 중앙 (0, 0, 0) | [factory.png](../public/models/previews/factory.png) |
| `public/models/warehouse.glb` | 8.00 × 0.80 × 6.00 | 652 | 36,848 | `concrete`, `steel`, `accent`, `slate` | 바닥 중앙 (0, 0, 0) | [warehouse.png](../public/models/previews/warehouse.png) |
| `public/models/pallet.glb` | 1.20 × 0.78 × 1.00 | 160 | 8,932 | `carton` | 바닥 중앙 (0, 0, 0) | [pallet.png](../public/models/previews/pallet.png) |
| `public/models/truck.glb` | 2.55 × 3.75 × 7.60 | 1,300 | 70,600 | `slate`, `body`, `steel`, `accent`, `glass`, `light`, `rubber` | 바닥 중앙 (0, 0, 0) | [truck.png](../public/models/previews/truck.png) |
| `public/models/conveyor.glb` | 1.30 × 1.076 × 3.20 | 516 | 28,208 | `steel`, `accent`, `slate` | 바닥 중앙 (0, 0, 0) | [conveyor.png](../public/models/previews/conveyor.png) |
| 합계 | | 3,644 | 200,936 | | | |

각 파일에는 원점의 정적 메시 노드 하나가 있다. glTF 기준 Y가 위이며, 공장 출하 도크와 창고 진입 쪽, 트럭의 운전석 전면 및 팔레트 포크 진입 면은 −Z를 향한다. 컨베이어의 길이 방향은 Z다. 공장의 색 변경에 쓰는 머티리얼은 `body`, `roof`, `accent`다. 팔레트는 단일 머티리얼과 단일 프리미티브로 구성되어 `InstancedMesh`에 바로 사용할 수 있다. 창고 바닥 위 팔레트 배치 높이는 Y = 0.14 m, 랙 받침 높이는 Y = 0.44 m다.

## Blender에서 재생성

1. Blender MCP의 `get_addon_status`와 `get_scene_info`로 연결과 열려 있는 씬을 확인한다. `execute_blender_code`에서 모델별로 `Flow 3D | Factory`와 같은 이름의 새 씬을 만들고 단위를 Metric, 스케일을 1로 설정한다. Blender 좌표계에서는 +Z가 위이고 +Y가 정면이다.
2. 각 씬에서 직육면체와 다각형 단면의 돌출 형상을 한 메시로 작성한다. `bpy.data.meshes.new`와 `Mesh.from_pydata`로 꼭짓점과 면을 정의하고, 각 면에 표의 머티리얼 슬롯을 지정한다. 메시 좌표 자체를 바닥 중앙에 맞추고 오브젝트의 위치와 회전은 0, 스케일은 1로 둔다. Blender UI에서 개별 오브젝트로 제작할 경우 조립 후 바닥 중앙에 원점을 두고 회전과 스케일을 적용한다.
   - **Factory**는 14 × 10 m 모서리를 깎은 기단, 회색 벽체, 낮은 박공지붕 순서로 만든다. +Y 면에 적재 플랫폼, 셔터 세 개, 차양과 범퍼를 추가하고 지붕 위에 환기구를 둔다.
   - **Warehouse**는 8 × 6 m 바닥에 통로 선을 넣는다. 정면에서 먼 쪽에 네 쌍의 기둥과 앞뒤 보를 세우고 3개 구획에 받침 살을 네 개씩 둔다.
   - **Pallet**은 간격을 둔 세 받침과 상판 위에 모서리를 깎은 박스 네 개를 한 단으로 배치한다. 받침과 상판은 48개, 박스는 112개의 삼각형이다.
   - **Truck**은 섀시와 적재함, 측면 단면을 돌출한 운전석 순서로 만든다. 3축에 12각 타이어를 두 개씩 배치하고 휠 허브, 유리, 그릴, 등과 뒷문을 추가한다.
   - **Conveyor**는 길이 3.20 m의 양쪽 레일, 네 다리와 가로 보를 배치한 후, 레일 사이에 8각 롤러 12개를 놓는다.
3. 모든 면을 플랫 셰이딩으로 지정한다. Principled BSDF의 Base Color에 회색 계열과 청록색 `accent`를 설정한다. `body`의 선형 RGB는 (0.31, 0.34, 0.37), `roof`는 (0.095, 0.115, 0.14), `accent`는 (0.035, 0.31, 0.30)이다.
4. 모델 씬을 활성화하고 `bpy.ops.export_scene.gltf`를 호출한다. `export_format="GLB"`, `use_active_scene=True`, `export_yup=True`, `export_draco_mesh_compression_enable=False`를 설정한다. 이미지·UV·버텍스 색상·애니메이션·스킨·모프·카메라·조명을 제외한다. `public/models`에 모델 이름으로 저장하고 기존 활성 씬으로 돌아간다.
5. 별도의 `Flow 3D | Preview Studio` 씬에 모델을 하나씩 링크한다. 연한 청회색 바닥, 직교 카메라와 세 개의 면 조명을 사용한다. Blender EEVEE에서 AgX 노출 −3.1, 160 샘플, 624 × 468 픽셀로 렌더링하고 `public/models/previews`에 모델과 같은 이름의 PNG를 저장한다.

## 검증

저장소 루트에서 아래 코드를 Node로 실행하면 GLB 헤더와 JSON 버전, Draco 확장 사용 여부, 삼각형 수와 용량을 확인할 수 있다.

```js
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

let total = 0;
for (const name of ["factory", "warehouse", "pallet", "truck", "conveyor"]) {
  const buffer = readFileSync(`public/models/${name}.glb`);
  const magic = buffer.toString("ascii", 0, 4);
  const version = buffer.readUInt32LE(4);
  assert.equal(magic, "glTF");
  assert.equal(version, 2);
  assert.equal(buffer.readUInt32LE(8), buffer.length);
  assert.equal(buffer.toString("ascii", 16, 20), "JSON");
  const json = JSON.parse(buffer.toString("utf8", 20, 20 + buffer.readUInt32LE(12)));
  assert.equal(json.asset.version, "2.0");
  const draco = "KHR_draco_mesh_compression";
  const dracoUsed = (json.extensionsUsed ?? []).includes(draco);
  assert.equal(dracoUsed, false);
  assert.ok(!(json.extensionsRequired ?? []).includes(draco));
  const triangles = json.meshes.flatMap((mesh) => mesh.primitives).reduce((sum, primitive) => {
    assert.equal(primitive.extensions?.[draco], undefined);
    assert.equal(primitive.mode ?? 4, 4);
    const count = json.accessors[primitive.indices].count;
    assert.equal(count % 3, 0);
    return sum + count / 3;
  }, 0);
  assert.ok(buffer.length <= 300_000);
  total += buffer.length;
  console.log(`${name}.glb ${magic} v${version} ${buffer.length} B ${triangles} tris ${draco} in extensionsUsed=${dracoUsed}`);
}
assert.ok(total <= 1_500_000);
console.log(`Total ${total} B`);
```

```text
factory.glb glTF v2 56348 B 1016 tris KHR_draco_mesh_compression in extensionsUsed=false
warehouse.glb glTF v2 36848 B 652 tris KHR_draco_mesh_compression in extensionsUsed=false
pallet.glb glTF v2 8932 B 160 tris KHR_draco_mesh_compression in extensionsUsed=false
truck.glb glTF v2 70600 B 1300 tris KHR_draco_mesh_compression in extensionsUsed=false
conveyor.glb glTF v2 28208 B 516 tris KHR_draco_mesh_compression in extensionsUsed=false
Total 200936 B
```
