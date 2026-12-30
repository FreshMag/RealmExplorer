// 3D view of the airship. Loaded only when it is needed: the schematic view
// works without this file and without three.js.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const D = window.AirshipData;
const here = (file) => new URL(file, import.meta.url).href;
const HALF = D.ROWS / 2;

// World axes: +X port, +Y up, +Z bow. One unit is one metre.
const worldX = (column) => (D.COLUMNS / 2 - column) * D.CELL;
const worldZ = (row) => (row - HALF) * D.CELL;
const BACKS = [Math.PI / 2, Math.PI, -Math.PI / 2, 0]; // turn that points the back of a piece at SIDES[i]
const LOW_WALL = 1.15;
const FULL_WALL = 2.72;

// sun: height and direction in degrees; sky: zenith, middle, horizon colours.
const LIGHTS = {
  alba: {
    sun: [11, 62], colour: 0xffc08a, power: 3.4, sky: [0x4f7fb5, 0xa9c3d6, 0xffd9b8], glow: 0xffb27a,
    cloud: 0xfff0e2, exposure: 0.95, ambient: 0.8, lamps: 1.4,
  },
  giorno: {
    sun: [44, 48], colour: 0xfff0d9, power: 3.9, sky: [0x2f74b8, 0x79b2dc, 0xd3e6f0], glow: 0xfff3da,
    cloud: 0xffffff, exposure: 0.92, ambient: 0.8, lamps: 0.25,
  },
  tramonto: {
    sun: [8, 128], colour: 0xff9148, power: 4, sky: [0x35518c, 0xb08aa0, 0xffb27c], glow: 0xff8a4a,
    cloud: 0xffd2b0, exposure: 0.95, ambient: 0.8, lamps: 1.8,
  },
  notte: {
    sun: [42, 60], colour: 0x9fb9ff, power: 1.3, sky: [0x050a1c, 0x0d1a38, 0x243a63], glow: 0x3d5688,
    cloud: 0x5c74a6, exposure: 1.1, ambient: 2.2, lamps: 3, night: true,
  },
};

const CATEGORY_TINT = {
  basic: 0xd8c39a, ship: 0xb9b2a2, craft: 0xd99a62, empower: 0xa996d6, harvest: 0x93bd7c,
  recruit: 0xd58585, research: 0x86aed2, trade: 0xd6bd62,
};

export async function createScene(container, { onPick, onDeck, onView }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  const small = Math.min(screen.width, screen.height) < 700;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.75 : 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.localClippingEnabled = true;
  container.append(renderer.domElement);
  const labels = document.createElement("div");
  labels.className = "airship-labels";
  container.append(labels);

  const loader = new GLTFLoader();
  const textures = new THREE.TextureLoader();
  const loadTexture = async (file, colour) => {
    const texture = await textures.loadAsync(here(file));
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (colour) texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  };
  const [shipFile, propsFile, planks, planksNormal, cloth, clothNormal] = await Promise.all([
    loader.loadAsync(here("ship.glb")),
    loader.loadAsync(here("props.glb")),
    loadTexture("planks-color.webp", true),
    loadTexture("planks-normal.webp", false),
    loadTexture("canvas-color.webp", true),
    loadTexture("canvas-normal.webp", false),
  ]);

  const scene = new THREE.Scene();
  const ship = new THREE.Group();
  scene.add(ship);

  /* ---------- Materials ---------- */

  const wood = (tint, options = {}) =>
    new THREE.MeshStandardMaterial({ map: planks, normalMap: planksNormal, color: tint, roughness: 0.78, ...options });
  const lampMaterials = [];
  // One set per zone, because hull and rigging are cut open independently.
  function shipMaterials() {
    const lamp = new THREE.MeshStandardMaterial({ color: 0xf2d49a, emissive: 0xffb050, roughness: 0.2 });
    lampMaterials.push(lamp);
    return {
      wood_hull: wood(0xf0dcc6, { side: THREE.DoubleSide }),
      wood_dark: wood(0x9c7a5e, { roughness: 0.7 }),
      canvas: new THREE.MeshStandardMaterial({
        map: cloth, normalMap: clothNormal, normalScale: new THREE.Vector2(0.5, 0.5), color: 0xfff8ea,
        roughness: 0.92, side: THREE.DoubleSide,
      }),
      brass: new THREE.MeshStandardMaterial({ color: 0xd2a04a, metalness: 0.92, roughness: 0.3 }),
      rope: new THREE.MeshStandardMaterial({ color: 0xb79c6c, roughness: 0.95 }),
      glass_warm: lamp,
    };
  }

  // Planks follow the grain: lengthwise along the ship, or upright on walls.
  function woodUv(geometry, { size = 2.4, upright = false } = {}) {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    const position = flat.getAttribute("position");
    const uv = new Float32Array(position.count * 2);
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < position.count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1);
      c.fromBufferAttribute(position, i + 2);
      const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      const [nx, ny, nz] = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)];
      [a, b, c].forEach((point, k) => {
        let pair;
        if (ny > 0.75) pair = [point.x, point.z];
        else if (nz > 0.93 && nz > nx) pair = upright ? [point.x, point.y] : [point.y, point.x];
        else pair = upright ? [point.z, point.y] : [point.y, point.z];
        uv[(i + k) * 2] = pair[0] / size;
        uv[(i + k) * 2 + 1] = pair[1] / size;
      });
    }
    flat.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    return flat;
  }

  const plain = (geometry) => {
    for (const name of Object.keys(geometry.attributes)) {
      if (!["position", "normal", "uv"].includes(name)) geometry.deleteAttribute(name);
    }
    return geometry;
  };

  /* ---------- Hull and rigging ---------- */

  const zones = { hull: new THREE.Group(), castle: new THREE.Group(), fins: new THREE.Group(), rigging: new THREE.Group() };
  const zoneMaterials = {};
  const propellers = [];
  const buckets = new Map();
  shipFile.scene.updateMatrixWorld(true);
  for (const zone of Object.keys(zones)) {
    zoneMaterials[zone] = shipMaterials();
    ship.add(zones[zone]);
  }
  shipFile.scene.traverse((node) => {
    if (!node.isMesh) return;
    let name = node.name;
    for (let up = node; up; up = up.parent) if (/^propeller_/.test(up.name)) name = up.name;
    const zone = /^(envelope|batten|hoop|cap|arm|rope)_/.test(name) ? "rigging" : /^(fin|spar)_/.test(name) ? "fins" : /^castle_/.test(name) ? "castle" : "hull";
    const material = zoneMaterials[zone][node.material.name];
    if (/^propeller_/.test(name)) {
      const mesh = new THREE.Mesh(node.geometry, material);
      node.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.castShadow = true;
      propellers.push(mesh);
      zones.hull.add(mesh);
      return;
    }
    let geometry = plain(node.geometry.clone()).applyMatrix4(node.matrixWorld);
    geometry = woodUv(geometry, { size: node.material.name === "canvas" ? 1.6 : 2.4 });
    const key = `${zone}/${node.material.name}`;
    if (!buckets.has(key)) buckets.set(key, { zone, material, parts: [] });
    buckets.get(key).parts.push(geometry);
  });
  for (const { zone, material, parts } of buckets.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(parts), material);
    mesh.castShadow = mesh.receiveShadow = true;
    zones[zone].add(mesh);
  }

  function outlineShape(points) {
    return new THREE.Shape(points.map(([row, x]) => new THREE.Vector2(x, -worldZ(row))));
  }
  const floorMaterial = wood(0xffe2bd, { roughness: 0.72 });
  const floors = Object.fromEntries(
    D.DECKS.map((deck) => {
      const geometry = new THREE.ExtrudeGeometry(outlineShape(D.hullOutline(deck.floor - 0.05, 0.17)), { depth: 0.16, bevelEnabled: false });
      geometry.rotateX(-Math.PI / 2).translate(0, deck.floor - 0.16, 0);
      const mesh = new THREE.Mesh(woodUv(plain(geometry)), floorMaterial);
      mesh.castShadow = mesh.receiveShadow = true;
      ship.add(mesh);
      return [deck.key, mesh];
    }),
  );

  // Closes the thickness of the hull where a deck view cuts it open.
  const rims = Object.fromEntries(
    D.DECKS.slice(1).map((deck) => {
      const height = deck.floor + LOW_WALL + 0.1;
      const shape = outlineShape(D.hullOutline(height));
      shape.holes.push(new THREE.Path(D.hullOutline(height, 0.2).map(([row, x]) => new THREE.Vector2(x, -worldZ(row)))));
      const geometry = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, height, 0);
      const mesh = new THREE.Mesh(woodUv(plain(geometry)), wood(0x8a6549, { side: THREE.DoubleSide }));
      mesh.visible = false;
      ship.add(mesh);
      return [deck.key, mesh];
    }),
  );

  /* ---------- Rooms ---------- */

  const pieces = new Map();
  const propMaterials = new Map();
  propsFile.scene.updateMatrixWorld(true);
  for (const name of Object.keys(D.PROPS)) {
    const node = propsFile.scene.getObjectByName(name);
    if (!node) continue;
    const parts = [];
    node.traverse((mesh) => {
      if (!mesh.isMesh) return;
      if (!propMaterials.has(mesh.material.name)) propMaterials.set(mesh.material.name, mesh.material.clone());
      parts.push({ geometry: mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), material: propMaterials.get(mesh.material.name) });
    });
    pieces.set(name, parts);
  }

  const wallMaterial = wood(0xfff0d8);
  const trimMaterial = wood(0x8a6549);
  const outlineMaterial = new THREE.MeshBasicMaterial({ color: 0xffd36b, toneMapped: false });
  const pickMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const roomMaterials = new Map(
    Object.entries(CATEGORY_TINT).map(([key, tint]) => [key, wood(tint, { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })]),
  );
  const frontSide = new Map();
  const cutMaterials = [
    ...Object.values(zoneMaterials.hull), ...Object.values(zoneMaterials.castle), floorMaterial, wallMaterial, trimMaterial,
    ...roomMaterials.values(), ...propMaterials.values(),
  ];

  let layout = [];
  let selected = null;
  let decks = {};
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);

  const boxAt = (width, height, depth, x, y, z) => new THREE.BoxGeometry(width, height, depth).translate(x, y, z);
  const mergeWood = (boxes, options) => woodUv(plain(mergeGeometries(boxes)), options);

  // Shape on the ground of a list of [column, row] points, ready to be laid flat.
  const groundShape = (points) => new THREE.Shape(points.map(([column, row]) => new THREE.Vector2(worldX(column), -worldZ(row))));

  // A line on the floor between two [column, row] points, wide enough to show
  // on both sides of a wall.
  function bar([c1, r1], [c2, r2]) {
    const [x1, z1, x2, z2] = [worldX(c1), worldZ(r1), worldX(c2), worldZ(r2)];
    return new THREE.BoxGeometry(0.3, 0.05, Math.hypot(x2 - x1, z2 - z1) + 0.1)
      .rotateY(Math.atan2(x2 - x1, z2 - z1))
      .translate((x1 + x2) / 2, 0.05, (z1 + z2) / 2);
  }

  // A wall that ends against the hull, which leans outwards: its top is longer
  // than its foot. Measured for one height, so it must not be stretched.
  function endWall(deck, { line, alongZ }, height) {
    const top = deck.floor + height;
    const middle = D.COLUMNS / 2;
    const axis = alongZ ? 1 : 0;
    const fixed = line[0][1 - axis];
    const isWhole = (value) => Math.abs(value - Math.round(value)) < 0.001;
    const reach = ([column, row]) => {
      if (!alongZ) return middle + (Math.sign(column - middle) * D.halfAt(top, row)) / D.CELL;
      const wanted = Math.abs(fixed - middle) * D.CELL;
      const step = row < D.ROWS / 2 ? -0.02 : 0.02;
      let end = row;
      while (Math.abs(end - row) < 2 && D.halfAt(top, end + step) >= wanted) end += step;
      return end;
    };
    const place = alongZ ? (value) => -worldZ(value) : worldX;
    const foot = line.map((point) => point[axis]);
    const head = line.map((point, i) => (isWhole(foot[i]) ? foot[i] : reach(point)));
    // Overlaps the next wall a little, as the straight ones do.
    const grow = (values) => values.map((value, i) => {
      const at = place(value);
      return isWhole(foot[i]) ? at + Math.sign(at - place(values[1 - i])) * 0.06 : at;
    });
    const [[a, b], [c, d]] = [grow(foot), grow(head)];
    const panel = new THREE.Shape([[a, 0], [b, 0], [d, height], [c, height]].map(([x, y]) => new THREE.Vector2(x, y)));
    const across = alongZ ? worldX(fixed) : worldZ(fixed);
    const wall = new THREE.ExtrudeGeometry(panel, { depth: 0.12, bevelEnabled: false }).translate(0, 0, -0.06);
    const trim = new THREE.BoxGeometry(Math.abs(d - c), 0.07, 0.18).translate((c + d) / 2, height + 0.035, 0);
    for (const geometry of [wall, trim]) {
      if (alongZ) geometry.rotateY(Math.PI / 2).translate(across, 0, 0);
      else geometry.translate(0, 0, across);
    }
    return { wall, trim };
  }

  function buildDeck(deck) {
    const group = new THREE.Group();
    const parts = { walls: new THREE.Group(), lengthwise: new THREE.Group(), trims: new THREE.Group(), upper: new THREE.Group(), ends: { low: new THREE.Group(), full: new THREE.Group() }, picks: [], group };
    group.position.y = deck.floor;
    parts.walls.add(parts.lengthwise);
    parts.upper.position.y = D.DECK_HEIGHT; // what stands on the roof of the castle
    group.add(parts.walls, parts.trims, parts.upper, parts.ends.low, parts.ends.full);
    const fixtures = D.FIXTURES.filter((fixture) => fixture.deck === deck.key);
    const rooms = layout.filter((room) => room.deck === deck.key);
    const spaces = [
      ...fixtures.map((f) => ({ id: f.id, label: f.name, cells: f.cells, kit: f.kit, category: "ship", open: f.id !== "motori", above: f.above, unnamed: !f.kit && f.id !== "ingresso", doors: f.doors ?? [] })),
      ...rooms.map((room) => {
        const type = D.FACILITIES.get(room.type);
        return { id: room.id, label: D.roomLabel(room), cells: room.cells, kit: type.kit, category: type.category, doors: D.doorsOf(room, layout) };
      }),
    ];

    const walls = [];
    const lengthwise = [];
    const trims = [];
    const ends = []; // walls that meet the hull: [piece side, along the ship?]
    const spots = { deck: [], above: [] }; // outline of the selected room
    const drawn = new Set();
    const furniture = new Map();
    for (const space of spaces) {
      const { pieces: ground, walls: sides, hull } = D.region(deck.key, space.cells);
      if (!space.open) {
        const tiles = new THREE.ShapeGeometry(ground.map((piece) => groundShape(piece.shape))).rotateX(-Math.PI / 2).translate(0, 0.012, 0);
        const floor = new THREE.Mesh(woodUv(plain(tiles)), roomMaterials.get(space.category));
        floor.receiveShadow = true;
        group.add(floor);
      }
      if (space.id === selected) {
        const lines = [...sides.map(({ line }) => line), ...hull.flatMap((curve) => curve.slice(1).map((point, i) => [curve[i], point]))];
        spots[space.above ? "above" : "deck"].push(...lines.map(([a, b]) => bar(a, b)));
      }

      const doorKeys = new Set(space.doors.map(([a, b]) => `${a}-${b}`));
      for (const { piece, next, side, line } of space.open ? [] : sides) {
        // Two adjoining rooms share one wall.
        const key = [`${piece.column}/${piece.row}`, `${piece.column + D.SIDES[side][0]}/${piece.row + D.SIDES[side][1]}`].sort().join(" ");
        if (drawn.has(key)) continue;
        drawn.add(key);
        const alongZ = D.SIDES[side][0] !== 0;
        const wall = alongZ ? lengthwise : walls;
        const [x, z] = [worldX((line[0][0] + line[1][0]) / 2), worldZ((line[0][1] + line[1][1]) / 2)];
        const strip = (length, offset, thick, height, y) =>
          alongZ ? boxAt(thick, height, length, x, y, z + offset) : boxAt(length, height, thick, x + offset, y, z);
        const isWhole = Math.abs(Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) - 1) < 0.001;
        if (!isWhole) {
          ends.push({ line, alongZ });
          continue;
        }
        // A door in either of two adjoining rooms opens the wall they share.
        const opened = next && (doorKeys.has(`${piece.owner}-${next.owner}`) ||
          spaces.some((other) => other !== space && other.doors.some(([a, b]) => a === next.owner && b === piece.owner))) &&
          D.cellId(piece.column, piece.row) === piece.owner && D.cellId(next.column, next.row) === next.owner;
        if (opened) {
          for (const end of [-1, 1]) {
            wall.push(strip(0.3, end * 0.6, 0.12, 1, 0.5));
            trims.push(strip(0.34, end * 0.58, 0.18, 0.07, 0.035));
          }
        } else {
          wall.push(strip(D.CELL + 0.12, 0, 0.12, 1, 0.5));
          trims.push(strip(D.CELL + 0.18, 0, 0.18, 0.07, 0.035));
        }
      }

      for (const item of space.kit ? D.furnish(deck.key, space.kit, space.cells, space.doors) : []) {
        const key = space.above ? `^${item.prop}` : item.prop;
        if (!furniture.has(key)) furniture.set(key, []);
        furniture.get(key).push(item);
      }

      const volume = new THREE.ExtrudeGeometry(ground.map((piece) => groundShape(piece.shape)), { depth: 1, bevelEnabled: false }).rotateX(-Math.PI / 2);
      const pick = new THREE.Mesh(volume, pickMaterial);
      const centre = space.cells.reduce((sum, cell) => [sum[0] + D.cellColumn(cell) + 0.5, sum[1] + D.cellRow(cell) + 0.5], [0, 0]);
      const floor = deck.floor + (space.above ? D.DECK_HEIGHT : 0);
      const anchor = new THREE.Vector3(worldX(centre[0] / space.cells.length), floor + 1.5, worldZ(centre[1] / space.cells.length));
      pick.userData = { id: space.id, deck: deck.key, label: space.label, above: space.above, unnamed: space.unnamed, floor, anchor };
      parts.picks.push(pick);
      (space.above ? parts.upper : group).add(pick);
    }

    // Odds and ends where nothing has been built. Clicks go straight through them.
    for (const item of D.clutter(deck.key, layout)) {
      if (!furniture.has(item.prop)) furniture.set(item.prop, []);
      furniture.get(item.prop).push(item);
    }
    if (deck.key === "ponte") {
      furniture.set("cannon", D.CANNONS.map(([column, row, back]) => ({ prop: "cannon", column: column + 0.5, row: row + 0.5, back })));
      // A lighter floor marks the inside of the castle.
      const inside = D.region(deck.key, [...D.usable.ponte].filter((cell) => D.inCastle(deck.key, cell))).pieces;
      const tiles = new THREE.ShapeGeometry(inside.map((piece) => groundShape(piece.shape))).rotateX(-Math.PI / 2).translate(0, 0.006, 0);
      const floor = new THREE.Mesh(woodUv(plain(tiles)), roomMaterials.get("basic"));
      floor.receiveShadow = true;
      group.add(floor);
      // Closes the top of the castle's front wall where a deck view cuts it.
      const half = deck.halfWidth(D.CASTLE_ROWS);
      for (const side of [-1, 1]) {
        trims.push(boxAt(half - 0.6, 0.07, 0.2, (side * (half + 0.6)) / 2, 0.035, worldZ(D.CASTLE_ROWS)));
      }
    }

    const mesh = (boxes, material, parent, options) => {
      if (boxes.length === 0) return;
      const object = new THREE.Mesh(mergeWood(boxes, options), material);
      object.castShadow = object.receiveShadow = true;
      parent.add(object);
    };
    mesh(walls, wallMaterial, parts.walls, { upright: true });
    mesh(lengthwise, wallMaterial, parts.lengthwise, { upright: true });
    mesh(trims, trimMaterial, parts.trims);
    for (const [variant, height] of [["low", LOW_WALL], ["full", FULL_WALL]]) {
      // In the side view only the walls across the ship are left standing.
      const shown = ends.filter(({ alongZ }) => variant === "low" || !alongZ).map((end) => endWall(deck, end, height));
      mesh(shown.map(({ wall }) => wall), wallMaterial, parts.ends[variant], { upright: true });
      if (variant === "low") mesh(shown.map(({ trim }) => trim), trimMaterial, parts.ends.low);
    }
    if (spots.deck.length > 0) group.add(new THREE.Mesh(mergeGeometries(spots.deck), outlineMaterial));
    if (spots.above.length > 0) parts.upper.add(new THREE.Mesh(mergeGeometries(spots.above), outlineMaterial));

    for (const [key, items] of furniture) {
      const above = key.startsWith("^");
      for (const { geometry, material } of pieces.get(above ? key.slice(1) : key) ?? []) {
        const instances = new THREE.InstancedMesh(geometry, material, items.length);
        items.forEach((item, i) => {
          quaternion.setFromAxisAngle(UP, BACKS[item.back] + THREE.MathUtils.degToRad(item.turn ?? 0));
          matrix.compose(new THREE.Vector3(worldX(item.column), 0.015, worldZ(item.row)), quaternion, new THREE.Vector3(1, 1, 1));
          instances.setMatrixAt(i, matrix);
        });
        instances.castShadow = instances.receiveShadow = true;
        instances.frustumCulled = false;
        instances.userData.shared = true;
        (above ? parts.upper : group).add(instances);
      }
    }
    ship.add(group);
    return parts;
  }

  function rebuild() {
    for (const parts of Object.values(decks)) {
      parts.group.traverse((node) => {
        if (node.isInstancedMesh) node.dispose();
        else if (node.isMesh) node.geometry.dispose();
      });
      ship.remove(parts.group);
    }
    decks = Object.fromEntries(D.DECKS.map((deck) => [deck.key, buildDeck(deck)]));
    applyView();
  }

  /* ---------- Sky and light ---------- */

  const skyColours = { zenith: { value: new THREE.Color() }, middle: { value: new THREE.Color() }, horizon: { value: new THREE.Color() } };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(3800, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, toneMapped: false,
      uniforms: { ...skyColours, glow: { value: new THREE.Color() }, sun: { value: new THREE.Vector3() }, disc: { value: 1 } },
      vertexShader: "varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `varying vec3 vDir;
        uniform vec3 zenith, middle, horizon, glow, sun;
        uniform float disc;
        void main(){
          vec3 dir = normalize(vDir);
          vec3 colour = mix(horizon, middle, smoothstep(-0.02, 0.22, dir.y));
          colour = mix(colour, zenith, smoothstep(0.12, 0.85, dir.y));
          float near = max(0.0, dot(dir, sun));
          colour = mix(colour, glow, 0.55 * pow(near, 6.0) + 0.35 * pow(near, 40.0));
          colour += disc * smoothstep(0.9993, 0.9997, near) * vec3(1.0, 0.95, 0.85);
          gl_FragColor = vec4(colour, 1.0);
          #include <colorspace_fragment>
          // A little noise hides the bands of the gradient.
          gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 160.0;
        }`,
    }),
  );
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const starPoints = new Float32Array(1500 * 3);
  for (let i = 0; i < 1500; i++) {
    const height = random() * 1.1 - 0.1;
    const angle = random() * Math.PI * 2;
    const flat = Math.sqrt(Math.max(0, 1 - height * height));
    starPoints.set([Math.cos(angle) * flat * 3000, height * 3000, Math.sin(angle) * flat * 3000], i * 3);
  }
  const stars = new THREE.Points(
    new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(starPoints, 3)),
    new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, transparent: true, opacity: 0.8, fog: false, toneMapped: false }),
  );
  scene.add(sky, stars);

  scene.fog = new THREE.Fog(0xffffff, 120, 620);

  // Soft white puffs, lit from above. Mixed in floating point: a canvas would leave a visible weave.
  function cloudTexture() {
    const [width, height] = [256, 128];
    const shades = new Float32Array(width * height);
    const alphas = new Float32Array(width * height);
    const puffs = Array.from({ length: 90 }, () => {
      const x = 128 + (random() + random() - 1) * 95;
      const reach = 1 - Math.abs(x - 128) / 115;
      return { x, y: 84 - random() * 55 * reach, r: 13 + random() * 23 * (0.4 + reach) };
    }).sort((a, b) => b.y - a.y);
    for (const { x, y, r } of puffs) {
      const shade = 1 - 0.18 * Math.max(0, (y - 30) / 60);
      for (let v = Math.max(0, Math.floor(y - r)); v < Math.min(height, y + r); v++) {
        for (let u = Math.max(0, Math.floor(x - r)); u < Math.min(width, x + r); u++) {
          const t = 1 - Math.hypot(u - x, v - y) / r;
          if (t <= 0) continue;
          const alpha = 0.5 * t * t * (3 - 2 * t);
          const at = v * width + u;
          shades[at] = shades[at] * (1 - alpha) + shade * alpha;
          alphas[at] = alphas[at] * (1 - alpha) + alpha;
        }
      }
    }
    const data = new Uint8Array(width * height * 4);
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const from = v * width + u;
        const to = ((height - 1 - v) * width + u) * 4;
        const shade = alphas[from] > 0 ? (shades[from] / alphas[from]) * 255 : 255;
        data[to] = data[to + 1] = Math.round(shade);
        data[to + 2] = Math.min(255, Math.round(shade + 5));
        data[to + 3] = Math.round(alphas[from] * 255);
      }
    }
    const texture = new THREE.DataTexture(data, width, height);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }
  const cloudMaterials = [0, 1, 2, 3].map(() =>
    new THREE.SpriteMaterial({ map: cloudTexture(), transparent: true, depthWrite: false, toneMapped: false, opacity: 0.92 }));
  const clouds = new THREE.Group();
  for (let i = 0; i < 74; i++) {
    const cloud = new THREE.Sprite(cloudMaterials[i % 4]);
    const angle = random() * Math.PI * 2;
    const distance = 50 + Math.sqrt(random()) * 420;
    const size = 46 + random() * 60 + distance * 0.24;
    cloud.position.set(Math.cos(angle) * distance, -36 - random() * 20, Math.sin(angle) * distance);
    cloud.scale.set(size, size * 0.46, 1);
    clouds.add(cloud);
  }
  scene.add(clouds);

  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -21, right: 21, top: 20, bottom: -20, near: 20, far: 160 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  const fill = new THREE.HemisphereLight(0xffffff, 0x8a7763, 0);
  scene.add(sun, sun.target, fill);
  const lamps = [[3.7, 5, worldZ(-1)], [-3.7, 5, worldZ(-1)], [0, 2.2, worldZ(17.4)]].map((position) => {
    const lamp = new THREE.PointLight(0xffa94d, 0, 26, 1.6);
    lamp.position.set(...position);
    ship.add(lamp);
    return lamp;
  });
  const cabinLamp = new THREE.PointLight(0xffc27a, 0, 60, 1.1);
  ship.add(cabinLamp);

  const pmrem = new THREE.PMREMGenerator(renderer);
  let environment = null;
  let light = LIGHTS.giorno;
  const sunDirection = new THREE.Vector3();

  function setLight(name) {
    light = LIGHTS[name] ?? LIGHTS.giorno;
    const [elevation, azimuth] = light.sun;
    sunDirection.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));
    const { uniforms } = sky.material;
    Object.values(skyColours).forEach((uniform, i) => uniform.value.set(light.sky[i]));
    uniforms.glow.value.set(light.glow);
    uniforms.sun.value.copy(sunDirection);
    uniforms.disc.value = 0; // the sun itself must not burn into the reflections
    sun.color.set(light.colour);
    scene.fog.color.set(light.sky[2]);
    cloudMaterials.forEach((material) => material.color.set(light.cloud));
    lampMaterials.forEach((material) => (material.emissiveIntensity = light.lamps));
    renderer.toneMappingExposure = light.exposure;

    // The sky itself lights the ship; ship and clouds stay out of that picture.
    sky.visible = true;
    const hidden = [ship, clouds, stars];
    hidden.forEach((object) => (object.visible = false));
    const next = pmrem.fromScene(scene, 0, 1, 5000);
    hidden.forEach((object) => (object.visible = true));
    uniforms.disc.value = 1;
    environment?.dispose();
    environment = next;
    scene.environment = environment.texture;
    applyView();
  }

  /* ---------- Views ---------- */

  // The sawn edge of hull and decks, drawn on the cut of the side view.
  const cutEdge = (() => {
    const heights = [...new Set(D.HULL_LEVELS.map(([height]) => height))].sort((a, b) => b - a);
    const ends = (height) => {
      const outline = D.hullOutline(height);
      return [outline[0][0], outline[outline.length / 2 - 1][0]].map((row) => worldZ(row));
    };
    const points = [];
    const quad = (a, b, c, d) => [a, b, c, a, c, d].forEach(([z, y]) => points.push(0, y, z));
    const bottom = heights[heights.length - 1];
    const inward = Math.sign(ends(0)[1] - ends(0)[0]) * 0.24;
    for (let i = 0; i < heights.length - 1; i++) {
      const [top, low] = [heights[i], heights[i + 1]];
      const [[sternTop, bowTop], [sternLow, bowLow]] = [ends(top), ends(low)];
      quad([sternTop, top], [sternTop + inward, top], [sternLow + inward, low], [sternLow, low]);
      quad([bowTop, top], [bowTop - inward, top], [bowLow - inward, low], [bowLow, low]);
    }
    // Stern, roof and front beam of the castle.
    const [roof, front] = [D.DECK_HEIGHT, worldZ(D.CASTLE_ROWS)];
    const stern = (height) => worldZ(-0.72 - (0.28 * (height - 1)) / 2.95);
    quad([stern(1.1), 1.1], [stern(1.1) + inward, 1.1], [stern(3.95) + inward, 3.95], [stern(3.95), 3.95]);
    quad([stern(roof), roof], [front + 0.27, roof], [front + 0.27, roof - 0.18], [stern(roof), roof - 0.18]);
    for (const [height, thick] of [...D.DECKS.map((deck) => [deck.floor, 0.2]), [bottom + 0.24, 0.24]]) {
      const [stern, bow] = ends(height);
      quad([stern, height], [bow, height], [bow, height - thick], [stern, height - thick]);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xe0b981, side: THREE.DoubleSide, toneMapped: false }));
    mesh.visible = false;
    ship.add(mesh);
    return mesh;
  })();
  const extent = new THREE.Box3().setFromObject(ship);

  const perspective = new THREE.PerspectiveCamera(36, 1, 1, 9000);
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 9000);
  const controls = new OrbitControls(perspective, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 12;
  controls.maxDistance = 110;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.zoomToCursor = false;

  let view = { camera: "prospettiva", deck: "nave", side: 1 };
  let frame = null;
  let flight = null;
  let dirty = true;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const heightCut = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  const castleCut = new THREE.Plane(new THREE.Vector3(0, -1, 0), LOW_WALL + 0.01);
  const lengthCut = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

  function applyView() {
    const { camera, deck, side } = view;
    const section = camera === "fianco";
    const whole = deck === "nave" || section || camera === "prua";
    const cut = !whole;
    const index = D.DECK_KEYS.indexOf(deck);

    // Flat views sit on the plain background of the page.
    const flat = camera !== "prospettiva";
    sky.visible = clouds.visible = !flat;
    stars.visible = !flat && Boolean(light.night);
    zones.rigging.visible = whole;
    zones.fins.visible = whole || deck === "ponte";
    zones.castle.visible = whole || deck === "ponte";
    D.DECKS.forEach((item, i) => {
      const parts = decks[item.key];
      const shown = section || (whole ? item.key === "ponte" : i === index);
      floors[item.key].visible = section || (whole ? i === 0 : i >= index);
      if (!parts) return;
      parts.group.visible = shown;
      const height = cut ? LOW_WALL : FULL_WALL;
      parts.walls.scale.y = height;
      parts.trims.position.y = height;
      parts.upper.visible = whole;
      parts.lengthwise.visible = !section;
      parts.ends.low.visible = cut;
      parts.ends.full.visible = !cut;
      parts.trims.visible = !section;
    });
    for (const [key, rim] of Object.entries(rims)) rim.visible = cut && key === deck;

    cutEdge.visible = section;
    cutEdge.position.x = -side * 0.03;
    const planes = [];
    if (cut && deck !== "ponte") {
      heightCut.constant = D.DECKS[index].floor + LOW_WALL + 0.1;
      planes.push(heightCut);
    }
    if (section) {
      lengthCut.normal.set(side, 0, 0);
      planes.push(lengthCut);
    }
    const slabs = section ? planes : [];
    const castle = section ? planes : cut && deck === "ponte" ? [castleCut] : [];
    const hullMaterials = new Set(Object.values(zoneMaterials.hull));
    const castleMaterials = new Set(Object.values(zoneMaterials.castle));
    for (const material of cutMaterials) {
      const next = hullMaterials.has(material) ? planes : castleMaterials.has(material) ? castle : slabs;
      if ((material.clippingPlanes?.length ?? 0) !== next.length) material.needsUpdate = true;
      material.clippingPlanes = next;
      material.clipShadows = true;
      // Seen through the cut, the inside of closed pieces must not vanish.
      if (!frontSide.has(material)) frontSide.set(material, material.side);
      const side = section ? THREE.DoubleSide : frontSide.get(material);
      if (material.side !== side) {
        material.side = side;
        material.needsUpdate = true;
      }
    }

    const direction = sunDirection.clone();
    if (section) direction.set(-side, 0.75, 0.45).normalize(); // light comes in through the cut
    if (camera === "pianta") direction.set(0.45, 1, 0.35).normalize();
    sun.position.copy(direction).multiplyScalar(85);
    const inside = cut || section;
    sun.intensity = light.power * (light.night && inside ? 1.3 : 1);
    scene.environmentIntensity = light.ambient;
    fill.intensity = (light.night ? 0.5 : 0.35) + (section ? 1.1 : inside ? 0.45 : 0);
    lamps.forEach((lamp) => (lamp.intensity = light.lamps > 1 ? light.lamps * 14 : 0));
    cabinLamp.intensity = inside && light.lamps > 1 ? light.lamps * 9 : 0;
    cabinLamp.position.set(section ? -side * 6 : 0, (index >= 0 && !whole ? D.DECKS[index].floor : -2) + 4.5, 0);

    controls.enabled = camera === "prospettiva";
    ship.position.y = 0;
    ship.rotation.set(0, 0, 0);
    renderer.shadowMap.needsUpdate = true;
    placeLabels();
    dirty = true;
  }

  const homes = {
    nave: { from: [29, 12, 35], at: [0, 1.9, 1.2] },
    deck: { from: [17, 25, 15], at: [0, 0, 0.6] },
  };
  function flyTo(home, floor, instant) {
    const aspect = Math.max(0.35, perspective.aspect);
    // On a tall screen the ship must fit in the width instead of the height.
    const back = aspect < 1.25 ? Math.min(2.1, Math.pow(1.25 / aspect, 0.72)) : 1;
    const target = new THREE.Vector3(...home.at).add(new THREE.Vector3(0, floor, 0));
    const position = new THREE.Vector3(...home.from).multiplyScalar(back).add(new THREE.Vector3(0, floor, 0));
    controls.maxDistance = Math.max(80, position.length() * 1.3);
    if (instant || still.matches) {
      controls.target.copy(target);
      perspective.position.copy(position);
      controls.update();
      flight = null;
    } else {
      flight = { t: 0, fromTarget: controls.target.clone(), target, fromPosition: perspective.position.clone(), position };
    }
    dirty = true;
  }

  function setView(next, instant = false) {
    const before = view;
    view = { ...view, ...next };
    if (view.camera === "prospettiva" && (instant || before.camera !== "prospettiva" || before.deck !== view.deck)) {
      const index = D.DECK_KEYS.indexOf(view.deck);
      flyTo(index < 0 ? homes.nave : homes.deck, index < 0 ? 0 : D.DECKS[index].floor, instant || before.camera !== "prospettiva");
    }
    applyView();
  }

  function aim() {
    const { clientWidth: width, clientHeight: height } = container;
    if (view.camera === "prospettiva") return perspective;
    let [w, h] = [width, height];
    let centre = [0, 0];
    if (view.camera === "pianta") {
      // Same scale and place as the plan drawn over this picture.
      if (!frame) return orthographic;
      const metres = D.CELL / frame.scale;
      [w, h] = [width * metres, height * metres];
      const middle = [(width / 2 - frame.left) / frame.scale, (height / 2 - frame.top) / frame.scale];
      const [column, row] = frame.horizontal ? [middle[1], middle[0]] : [middle[0], D.ROWS - middle[1]];
      orthographic.position.set(worldX(column), 60, worldZ(row));
      orthographic.up.set(frame.horizontal ? 1 : 0, 0, frame.horizontal ? 0 : 1);
      orthographic.lookAt(worldX(column), 0, worldZ(row));
    } else {
      const wanted = view.camera === "fianco" ? [extent.max.z - extent.min.z + 3, 24] : [extent.max.x - extent.min.x + 2, 24];
      const scale = Math.max(wanted[0] / width, wanted[1] / height);
      [w, h] = [width * scale, height * scale];
      centre = [0, 1.6];
      orthographic.up.set(0, 1, 0);
      const middle = view.camera === "fianco" ? (extent.min.z + extent.max.z) / 2 : 0;
      orthographic.position.set(view.camera === "fianco" ? -view.side * 80 : 0, centre[1], view.camera === "prua" ? 90 : middle);
      orthographic.lookAt(0, centre[1], view.camera === "prua" ? 0 : middle);
    }
    Object.assign(orthographic, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 });
    orthographic.updateProjectionMatrix();
    return orthographic;
  }

  /* ---------- Labels and picking ---------- */

  let tags = [];
  function placeLabels() {
    labels.replaceChildren();
    tags = [];
    const inPerspective = view.camera === "prospettiva" && view.deck !== "nave";
    if (!inPerspective && view.camera !== "fianco") return;
    for (const deck of D.DECKS) {
      const parts = decks[deck.key];
      if (!parts || !parts.group.visible) continue;
      for (const pick of parts.picks) {
        const { anchor, label, id, above, unnamed, floor } = pick.userData;
        if (unnamed || (above && !parts.upper.visible)) continue;
        if (view.camera === "fianco" && anchor.x * view.side < -0.8) continue;
        const tag = document.createElement("button");
        tag.type = "button";
        tag.className = "airship-tag";
        tag.classList.toggle("is-selected", id === selected);
        tag.textContent = label;
        tag.addEventListener("click", () => onPick(id, deck.key));
        labels.append(tag);
        // In the side view names hang under the ceiling, clear of the furniture.
        const at = view.camera === "fianco" ? anchor.clone().setY(floor + 2.4) : anchor;
        tags.push({ tag, anchor: at, width: tag.offsetWidth, height: tag.offsetHeight });
      }
    }
  }
  const projected = new THREE.Vector3();
  function moveLabels(camera) {
    const { clientWidth: width, clientHeight: height } = container;
    const placed = [];
    for (const item of tags) {
      projected.copy(item.anchor).project(camera);
      item.tag.hidden = Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || projected.z > 1;
      if (item.tag.hidden) continue;
      placed.push(Object.assign(item, { x: ((projected.x + 1) / 2) * width, y: ((1 - projected.y) / 2) * height }));
    }
    placed.sort((a, b) => a.y - b.y);
    placed.forEach((item, i) => {
      for (const other of placed.slice(0, i)) {
        const near = Math.abs(item.x - other.x) < (item.width + other.width) / 2 + 2;
        if (near && Math.abs(item.y - other.y) < item.height + 2) item.y = other.y + item.height + 2;
      }
      item.tag.style.transform = `translate(-50%, -50%) translate(${item.x}px, ${item.y}px)`;
    });
  }

  const raycaster = new THREE.Raycaster();
  let pressed = null;
  renderer.domElement.addEventListener("pointerdown", (event) => (pressed = [event.clientX, event.clientY]));
  renderer.domElement.addEventListener("pointerup", (event) => {
    if (!pressed || Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > 6) return;
    const box = renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2);
    raycaster.setFromCamera(pointer, aim());
    if (view.camera === "prospettiva" && view.deck === "nave") {
      // From outside, a click on the ship opens the deck at that height.
      const hit = raycaster.intersectObjects([zones.hull, zones.castle, ...D.DECK_KEYS.map((key) => floors[key]).filter((f) => f.visible)], true)[0];
      if (hit) onDeck(D.DECK_KEYS[Math.min(2, Math.max(0, Math.ceil(-hit.point.y / D.DECK_HEIGHT - 0.35)))]);
      return;
    }
    const picks = Object.values(decks).filter((parts) => parts.group.visible).flatMap((parts) => parts.picks.filter((pick) => !pick.userData.above || parts.upper.visible));
    const hit = raycaster.intersectObjects(picks, false).find(
      ({ point }) => view.camera !== "fianco" || point.x * view.side > -0.2,
    );
    if (hit) onPick(hit.object.userData.id, hit.object.userData.deck);
    else onPick(null, view.deck);
  });
  controls.addEventListener("start", () => (flight = null));
  controls.addEventListener("change", () => (dirty = true));

  /* ---------- Loop ---------- */

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height);
    perspective.aspect = width / height;
    perspective.updateProjectionMatrix();
    dirty = true;
  }

  let last = 0;
  let clock = 0;
  function tick(now) {
    const step = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    const moving = !still.matches && view.camera === "prospettiva";
    if (flight) {
      flight.t = Math.min(1, flight.t + step / 0.9);
      const ease = 1 - Math.pow(1 - flight.t, 3);
      controls.target.lerpVectors(flight.fromTarget, flight.target, ease);
      perspective.position.lerpVectors(flight.fromPosition, flight.position, ease);
      if (flight.t === 1) flight = null;
      dirty = true;
    }
    if (controls.enabled) controls.update();
    if (moving) {
      clock += step;
      propellers.forEach((propeller, i) => (propeller.rotation.z = clock * (i % 2 ? -5 : 5)));
      clouds.rotation.y = clock * 0.004;
      if (view.deck === "nave") {
        ship.position.y = Math.sin(clock * 0.55) * 0.28;
        ship.rotation.set(Math.sin(clock * 0.4) * 0.006, 0, Math.sin(clock * 0.47) * 0.011);
      }
      dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    const camera = aim();
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    moveLabels(camera);
    onView?.();
  }

  resize();
  setLight("giorno");
  return {
    canvas: renderer.domElement,
    setLayout(rooms, selectedId) {
      layout = rooms;
      selected = selectedId;
      rebuild();
    },
    setView,
    setLight,
    setFrame(next) {
      frame = next;
      dirty = true;
    },
    resetCamera() {
      const index = D.DECK_KEYS.indexOf(view.deck);
      flyTo(index < 0 ? homes.nave : homes.deck, index < 0 ? 0 : D.DECKS[index].floor, false);
    },
    resize,
    start() {
      resize();
      renderer.setAnimationLoop(tick);
    },
    stop() {
      renderer.setAnimationLoop(null);
    },
  };
}
