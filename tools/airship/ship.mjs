// Writes ship.marmor from the hull shape in airship/data.js, so that the model
// and the building grid always agree. Marmor axes: +X port, -Y bow, +Z up.
export function shipScript(D) {
  const n = (value) => String(Math.round(value * 1000) / 1000);
  const point = (p) => `(${p.map(n).join(",")})`;
  const list = (points) => `[${points.map(point).join(",")}]`;
  const yOf = (row) => -(row - D.ROWS / 2) * D.CELL;
  const lerp = (a, b, t) => a + (b - a) * t;
  const levels = D.HULL_LEVELS;
  const STEPS = 34;
  const across = [-0.6, -0.2, 0.2, 0.6];
  const ring = ([z, side]) => {
    const port = Array.from({ length: STEPS + 1 }, (_, i) => side(i / STEPS));
    const [sternRow, sternHalf] = port[0];
    return [
      ...port.map(([row, half]) => [half, yOf(row), z]),
      ...[...port].reverse().map(([row, half]) => [-half, yOf(row), z]),
      ...across.map((t) => [t * sternHalf, yOf(sternRow), z]),
    ];
  };
  const loop = (level) => {
    const points = ring(level);
    return [...points, points[0]];
  };
  const at = (index) => levels[index];
  const sideAt = (index, row) => {
    const side = at(index)[1];
    let [lo, hi] = [0, 1];
    for (let i = 0; i < 30; i++) {
      const u = (lo + hi) / 2;
      if (side(u)[0] < row) lo = u;
      else hi = u;
    }
    return side(lo)[1];
  };

  const lines = ['units("m")'];
  const add = (...text) => lines.push(...text);
  // Overlapping pieces stay separate parts: the site merges them by material.
  const pieces = (name, items, material) =>
    items.forEach((item, i) => add(`${name}_${i + 1} = ${item} | ${material}`));
  const WOOD = {
    hull: 'mat("wood_hull", color="#8a5a36", roughness=0.75)',
    dark: 'mat("wood_dark", color="#4b2f1d", roughness=0.7)',
    canvas: 'mat("canvas", color="#efe3c8", roughness=0.9, double_sided=true)',
    brass: 'mat("brass", color="#c9983f", metallic=0.9, roughness=0.32)',
    rope: 'mat("rope", color="#b79c6c", roughness=0.95)',
    glass: 'mat("glass_warm", color="#f2d49a", roughness=0.15, emissive="#ffb85c", emissive_strength=1)',
  };

  // Outer skin and a slightly smaller inner one, joined along the top: laid by
  // hand because an even thickness would fold over itself at the sharp bow.
  const inner = levels.slice(0, -2).map(([z, side], index) => [
    index === levels.length - 3 ? z + 0.2 : z,
    (u) => {
      const [row, half] = side(u);
      return [row + lerp(0.16, -0.4, u), Math.max(0.02, half - 0.2)];
    },
  ]);
  const skins = [levels.map(ring), inner.map(ring)];
  const around = skins[0][0].length;
  const inside = levels.length * around;
  const faces = [];
  const quads = (from, to, flip) => {
    for (let i = 0; i < around; i++) {
      const j = (i + 1) % around;
      const quad = [from + i, from + j, to + j, to + i];
      faces.push(flip ? quad.reverse() : quad);
    }
  };
  for (let k = 0; k < levels.length - 1; k++) quads(k * around, (k + 1) * around, true);
  for (let k = 0; k < inner.length - 1; k++) quads(inside + k * around, inside + (k + 1) * around, false);
  quads(0, inside, false);
  const cap = (from, flip) => {
    // Port and starboard points mirror each other: close the bottom with strips.
    const strip = [];
    const count = STEPS + 1;
    for (let i = 0; i < STEPS; i++) strip.push([from + i, from + i + 1, from + 2 * count - 2 - i, from + 2 * count - 1 - i]);
    strip[0].push(...across.map((_, i) => from + 2 * count + i)); // along the transom
    faces.push(...strip.map((face) => (flip ? face.reverse() : face)));
  };
  cap((levels.length - 1) * around, true);
  cap(inside + (inner.length - 1) * around, false);
  add(`hull = polyhedron(${list(skins.flat(2))}, [${faces.map((f) => `[${f.join(",")}]`).join(",")}]) | ${WOOD.hull}`);

  // Rails and strakes that follow the hull.
  const strake = (index, width, height, out = 0) =>
    `sweep([(${-width},${-height}),(${width},${-height}),(${width},${height}),(${-width},${height})], ${list(
      loop([at(index)[0], (u) => {
        const [row, half] = at(index)[1](u);
        return [row + (u === 1 ? out : 0), half + out];
      }]),
    )}, closed=true)`;
  add(`rail = ${strake(0, 0.17, 0.09)} | ${WOOD.dark}`);
  add(`strake_a = ${strake(2, 0.08, 0.16, 0.05)} | ${WOOD.dark}`);
  add(`strake_b = ${strake(4, 0.07, 0.13, 0.05)} | ${WOOD.dark}`);
  add(`strake_c = ${strake(6, 0.06, 0.11, 0.04)} | ${WOOD.dark}`);

  // Keel and stem in one beam, from the stern along the bottom and up the bow.
  const stern = levels.map(([z, side]) => [0, yOf(side(0)[0]) + 0.05, z]).slice(5);
  const stem = levels.map(([z, side]) => [0, yOf(side(1)[0]) - 0.08, z]).reverse();
  add(`keel = tube(${list([...stern, ...stem, [0, yOf(18) - 0.4, 2.1]])}, r=0.2, segs=8) | ${WOOD.dark}`);
  add(`bowsprit = tube([(0,${n(yOf(16.4))},0.9),(0,${n(yOf(18.8))},1.9),(0,${n(yOf(20.8))},2.6)], r=[0.24,0.17,0.08], segs=12) | ${WOOD.dark}`);

  // Portholes below deck, one per square and a half.
  const holes = [];
  for (let row = 3.5; row <= 11.5; row += 2) {
    const half = sideAt(3, row);
    const slope = (sideAt(3, row + 0.3) - sideAt(3, row - 0.3)) / (0.6 * D.CELL);
    const turn = (Math.atan(slope) * 180) / Math.PI;
    for (const side of [1, -1]) holes.push([[side * (half + 0.02), yOf(row), -1.45], side * turn, side]);
  }
  const place = (name) => holes.map(([p, turn]) => `(${name} | rot(0,0,${n(turn)}) | move${point(p)})`);
  add(`_ring = torus(0.34, 0.065) | rot(0,90,0)`);
  add(`_pane = cyl(0.31, 0.3, segs=20, axis=x)`);
  pieces("porthole_ring", place("_ring"), WOOD.brass);
  pieces("porthole_glass", place("_pane"), WOOD.glass);

  // Stern windows, two rows.
  const sternY = (index) => yOf(at(index)[1](0)[0]);
  const windows = [];
  for (const [index, z, xs] of [[3, -1.4, [-2.6, -1.3, 0, 1.3, 2.6]], [5, -4.4, [-0.7, 0.7]]]) {
    for (const x of xs) windows.push([x, sternY(index), z]);
  }
  add(`_win = box(0.9,0.34,1.3) | bevel("vertical", 0.02, 1)`);
  add(`_frame = box(1.14,0.4,1.54) | cut(box(0.86,2,1.26)) | add(box(0.07,0.36,1.4)) | add(box(1,0.36,0.07) | move(0,0,0.1))`);
  pieces("stern_glass", windows.map((w) => `_win | move${point(w)}`), WOOD.glass);
  pieces("stern_frame", windows.map((w) => `_frame | move${point(w)}`), WOOD.dark);

  // Aftercastle: the sides go on above the rail, around the stern, and carry a
  // roof with the helm on it. The front wall has the only entrance.
  const END = D.CASTLE_ROWS;
  const ROOF = D.DECK_HEIGHT;
  const TOP = ROOF + 0.95;
  const castleRing = (z, inset, end = END) => {
    const lift = (z - 1) / (TOP - 1);
    const port = Array.from({ length: 9 }, (_, i) => {
      const row = lerp(-0.72 - 0.28 * lift + inset / D.CELL, end, i / 8);
      return [sideAt(0, Math.max(row, -0.7)) * (1 - 0.02 * lift) - inset, yOf(row)];
    }).reverse();
    const stern = port[port.length - 1];
    const back = [0.6, 0.2, -0.2, -0.6].map((t) => [t * stern[0], stern[1]]);
    return [...port, ...back, ...[...port].reverse().map(([x, y]) => [-x, y])];
  };
  {
    const WALL = 0.16;
    const heights = [1, 2.4, TOP];
    const rings = [...heights.map((z) => castleRing(z, 0).map((p) => [...p, z])), ...heights.map((z) => castleRing(z, WALL).map((p) => [...p, z]))];
    const size = rings[0].length;
    const id = (ring, i) => ring * size + i;
    const sides = [];
    for (let i = 0; i < size - 1; i++) {
      for (let k = 0; k < 2; k++) {
        sides.push([id(k, i), id(k, i + 1), id(k + 1, i + 1), id(k + 1, i)]);
        sides.push([id(k + 3, i), id(k + 4, i), id(k + 4, i + 1), id(k + 3, i + 1)]);
      }
      sides.push([id(2, i), id(2, i + 1), id(5, i + 1), id(5, i)], [id(0, i), id(3, i), id(3, i + 1), id(0, i + 1)]);
    }
    const last = size - 1;
    sides.push([id(0, 0), id(1, 0), id(2, 0), id(5, 0), id(4, 0), id(3, 0)], [id(0, last), id(3, last), id(4, last), id(5, last), id(2, last), id(1, last)]);
    add(`castle_shell = polyhedron(${list(rings.flat())}, [${sides.map((f) => `[${f.join(",")}]`).join(",")}]) | ${WOOD.hull}`);
  }
  const front = yOf(END);
  const half = castleRing(ROOF, 0)[0][0];
  add(`castle_roof = extrude2d(${list(castleRing(ROOF, 0.1, END + 0.18))}, ${n(ROOF - 0.16)}, ${n(ROOF)}) | ${WOOD.hull}`);
  add(`castle_front = extrude2d([(${n(-half + 0.1)},0),(-0.6,0),(-0.6,2.15),(0.6,2.15),(0.6,0),(${n(half - 0.1)},0),(${n(half - 0.1)},${n(ROOF - 0.17)}),(${n(-half + 0.1)},${n(ROOF - 0.17)})], -0.07, 0.07) | rot(90,0,0) | move(0,${n(front)},0) | ${WOOD.hull}`);
  pieces("castle_jamb", [
    ...[-0.66, 0.66].map((x) => `box(0.14,0.24,2.2,z0=0) | move(${x},${n(front)},0)`),
    `box(1.6,0.24,0.16) | move(0,${n(front)},2.24)`,
    `box(${n(half * 2 + 0.1)},0.2,0.2) | move(0,${n(front - 0.2)},${n(ROOF - 0.1)})`,
  ], WOOD.dark);
  // Railing of the roof, open where the two ladders arrive.
  const gaps = [-3, 3];
  const posts = [];
  for (let x = -half + 0.12; x <= half - 0.1; x += (2 * half - 0.24) / 16) {
    if (gaps.every((gap) => Math.abs(x - gap) > 0.6)) posts.push(x);
  }
  pieces("castle_post", posts.map((x) => `cyl(0.045,0.85,segs=8,z0=${n(ROOF)}) | move(${n(x)},${n(front - 0.12)},0)`), WOOD.dark);
  pieces("castle_rail", [
    ...[[-half, -3.62], [-2.38, 2.38], [3.62, half]].map(([a, b]) => `box(${n(b - a)},0.14,0.1) | move(${n((a + b) / 2)},${n(front - 0.12)},${n(ROOF + 0.88)})`),
    `sweep([(-0.14,-0.07),(0.14,-0.07),(0.14,0.07),(-0.14,0.07)], ${list(castleRing(TOP, 0.08).map((p) => [...p, TOP + 0.02]))})`,
    `sweep([(-0.07,-0.1),(0.07,-0.1),(0.07,0.1),(-0.07,0.1)], ${list(castleRing(ROOF, -0.04).map((p) => [...p, ROOF - 0.08]))})`,
  ], WOOD.dark);
  const back = castleRing(2, 0)[8][1];
  const lights = [...[-2.5, 0, 2.5].map((x) => [x, back - 0.02, 1.9])];
  pieces("castle_glass", [
    ...lights.map((w) => `box(0.9,0.34,1.1) | move${point(w)}`),
    ...[-1.75, 1.75].map((x) => `box(0.7,0.24,0.8) | move(${x},${n(front)},1.6)`),
  ], WOOD.glass);
  pieces("castle_frame", [
    ...lights.map((w) => `box(1.14,0.4,1.34) | cut(box(0.86,2,1.06)) | add(box(0.07,0.36,1.2)) | move${point(w)}`),
    ...[-1.75, 1.75].map((x) => `box(0.9,0.3,1) | cut(box(0.66,2,0.76)) | add(box(0.06,0.26,0.9)) | move(${x},${n(front)},1.6)`),
  ], WOOD.dark);

  // Two gas envelopes, one ahead of the other, as on the campaign's map.
  const LENGTH = 11;
  const RADIUS = 2.3;
  const profile = (t) => RADIUS * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t))), 0.72);
  const PROFILE = Array.from({ length: 25 }, (_, i) => i / 24);
  const gores = 12;
  [["fore", 11.7], ["aft", 4]].forEach(([name, row]) => {
    const y = yOf(row);
    const z = 8.7;
    // Shallow scallops between the battens make the canvas look inflated.
    const rings = PROFILE.map((t) => {
      const radius = Math.max(0.05, profile(t));
      return Array.from({ length: gores * 5 }, (_, i) => {
        const angle = (i / (gores * 5)) * 2 * Math.PI;
        const puff = 1 + 0.035 * Math.abs(Math.sin((angle * gores) / 2));
        return [radius * puff * Math.cos(angle), y + (t - 0.5) * LENGTH, z + radius * puff * Math.sin(angle)];
      });
    });
    add(`envelope_${name} = loft([${rings
      .map((r, k) => `(${n(PROFILE[k] * LENGTH)}, ${list(r.map(([x, , zz]) => [x, zz - z]))})`)
      .join(",")}]) | rot(90,0,0) | move(0,${n(y + LENGTH / 2)},${n(z)}) | ${WOOD.canvas}`);

    const battens = [];
    for (let g = 0; g < gores; g += 2) {
      const angle = (g / gores) * 2 * Math.PI;
      battens.push(PROFILE.map((t) => {
        const radius = Math.max(0.05, profile(t)) + 0.02;
        return [radius * Math.cos(angle), y + (t - 0.5) * LENGTH, z + radius * Math.sin(angle)];
      }));
    }
    pieces(`batten_${name}`, battens.map((b) => `tube(${list(b)}, r=0.06, segs=6)`), WOOD.dark);
    const hoops = [0.22, 0.5, 0.78].map((t) => {
      const radius = profile(t) * 1.03;
      return `(torus(${n(radius)}, 0.07) | rot(90,0,0) | move(0,${n(y + (t - 0.5) * LENGTH)},${n(z)}))`;
    });
    pieces(`hoop_${name}`, hoops, WOOD.brass);
    pieces(`cap_${name}`, [-0.5, 0.5].map((t) => `sphere(0.22, segs=16) | move(0,${n(y + t * LENGTH)},${n(z)})`), WOOD.brass);

    const arms = [];
    const ropes = [];
    for (const t of [0.22, 0.78]) {
      const armRow = row + (0.5 - t) * (LENGTH / D.CELL);
      for (const side of [1, -1]) {
        const base = armRow < END ? TOP : 1; // on the castle or on the rail
        const foot = sideAt(0, armRow) - 0.05;
        const top = profile(t);
        const ay = yOf(armRow);
        arms.push(`tube(bezier([(${n(side * foot)},${n(ay)},${n(base - 0.1)}),(${n(side * (foot + 0.5))},${n(ay)},${n(base + 2.6)}),(${n(side * (top + 1.4))},${n(ay)},${n(z - 1.5)}),(${n(side * top * 0.98)},${n(ay)},${n(z - 0.3)})], segs=14), r=[0.17,0.13,0.09], segs=10)`);
        for (const shift of [-1.1, 1.1]) {
          const ropeRow = armRow + shift;
          const cleat = ropeRow < END ? TOP + 0.05 : 1.1;
          ropes.push(`tube([(${n(side * (sideAt(0, ropeRow) - 0.02))},${n(yOf(ropeRow))},${n(cleat)}),(${n(side * top * 0.9)},${n(ay)},${n(z - top * 0.45)})], r=0.035, segs=6)`);
        }
      }
    }
    pieces(`arm_${name}`, arms, WOOD.dark);
    pieces(`rope_${name}`, ropes, WOOD.rope);
  });

  // Fin sails: a curved spar and a billowing membrane behind it.
  const fins = [
    ["a", 4.6, 6.9, -5.4, 2.4, 2.3],
    ["b", 7.6, 4.9, -3.7, 1.6, 1.7],
    ["c", 13, 5.6, -4, 2, 1.9],
  ];
  for (const [name, row, reach, sweep, rise, chord] of fins) {
    const root = sideAt(0, row) + 0.15;
    for (const [label, side] of [["port", 1], ["starboard", -1]]) {
      const spar = (u) => [
        side * (root + reach * Math.sin((u * Math.PI) / 2)),
        yOf(row) - sweep * u * u,
        0.9 + rise * Math.pow(u, 1.4),
      ];
      const width = (u) => chord * Math.pow(Math.sin(Math.PI * Math.min(1, 0.14 + 0.86 * u)), 0.8) + 0.05;
      const rows = Array.from({ length: 7 }, (_, j) =>
        Array.from({ length: 17 }, (_, i) => {
          const u = i / 16;
          const v = j / 6;
          const [x, y, z] = spar(u);
          const back = y + width(u) * v;
          // The foot of the sail stays outside the rail.
          const rail = sideAt(0, D.ROWS / 2 - back / D.CELL) + 0.2;
          return [
            side * Math.max(rail + 1.6 * u, Math.abs(x) - width(u) * v * 0.45),
            back,
            z - 0.55 * Math.sin(Math.PI * v) * Math.sin(Math.PI * u),
          ];
        }),
      );
      add(`fin_${name}_${label} = sheet([${rows.map(list).join(",")}], t=0.035) | ${WOOD.canvas}`);
      const sparPath = Array.from({ length: 17 }, (_, i) => spar(i / 16));
      const ribs = [0.25, 0.5, 0.75].map((u) => {
        const i = Math.round(u * 16);
        return `tube(${list(rows.map((r) => [r[i][0], r[i][1], r[i][2] + 0.03]))}, r=0.035, segs=6)`;
      });
      pieces(`spar_${name}_${label}`, [`tube(${list(sparPath)}, r=[0.16,0.11,0.04], segs=8)`, ...ribs], WOOD.dark);
    }
  }

  // Rudder and propellers.
  const sy = sternY(3);
  add(`rudder = extrude2d([(0,-5.6),(2.6,-6.4),(3.9,-4),(3.1,-0.6),(1.2,0.8),(0,0.6)], -0.07, 0.07) | rot(90,0,0) | rot(0,0,90) | move(0,${n(sy + 0.15)},0) | ${WOOD.dark}`);
  add(`_blade = sheet([[(0.12,-0.1,-0.12),(0.7,-0.16,-0.3),(1.35,-0.1,-0.26),(1.7,-0.02,-0.05)],[(0.12,0.1,0.12),(0.7,0.12,0.2),(1.35,0.08,0.2),(1.7,0.02,0.05)]], t=0.05)`);
  for (const [label, x] of [["port", 2.5], ["starboard", -2.5]]) {
    const y = sy + 1.5;
    const blades = [0, 90, 180, 270].map((a) => `(_blade | rot(0,${a},0))`);
    add(`propeller_${label} = cyl(0.26,0.6,segs=20,axis=y) | add(cone(0.24,0.02,0.4) | rot(-90,0,0) | move(0,0.48,0))${blades.map((b) => ` | add(${b})`).join("")} | move(${x},${n(y)},-3.4) | ${WOOD.brass} | pivot((${x},${n(y)},-3.4))`);
    pieces(`shaft_${label}`, [
      `tube([(${n(x * 0.92)},${n(sy - 0.6)},-3.4),(${x},${n(y - 0.2)},-3.4)], r=0.13, segs=10)`,
      `torus(1.85,0.09) | rot(90,0,0) | move(${x},${n(y)},-3.4)`,
      `tube([(${x},${n(y)},-1.55),(${n(x * 0.95)},${n(sy)},-1.7)], r=0.07, segs=8)`,
    ], WOOD.dark);
  }

  // Lanterns at stern and bow.
  const lamps = [[3.7, yOf(-0.8), TOP + 0.08], [-3.7, yOf(-0.8), TOP + 0.08], [0, yOf(17.2), 1.35]];
  for (const [name, spots] of [["castle_lantern", lamps.slice(0, 2)], ["lantern", lamps.slice(2)]]) {
    const lit = (shape) => spots.map((p) => `${shape} | move${point(p)}`);
    pieces(`${name}_glass`, lit("cyl(0.17,0.42,segs=8) | move(0,0,0.65)"), WOOD.glass);
    pieces(`${name}_post`, lit("cyl(0.05,0.46,segs=8,z0=0)"), WOOD.brass);
    pieces(`${name}_foot`, lit("cyl(0.22,0.06,segs=8) | move(0,0,0.42)"), WOOD.brass);
    pieces(`${name}_roof`, lit("cone(0.26,0.03,0.24,segs=8) | move(0,0,0.99)"), WOOD.brass);
  }
  return lines.join("\n") + "\n";
}
