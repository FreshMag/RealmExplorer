// Photographs every piece of props.glb: top.webp (seen from above, for the 2D
// plan) and icons.webp (three quarters, for the catalogue). Needs Chrome, the
// playwright-core package and an unpacked three package:
//   node tools/airship/sprites.mjs <folder with node_modules> <three folder>
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const [modules, three] = process.argv.slice(2);
const { chromium } = createRequire(path.join(path.resolve(modules), "x.js"))("playwright-core");
const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "airship");

const PAGE = `<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script src="/airship/data.js"></script><script type="module">
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
const names = Object.keys(AirshipData.PROPS);
const { scene: gltf } = await new GLTFLoader().loadAsync("/airship/props.glb");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.75;
const sun = new THREE.DirectionalLight(0xfff0d8, 2.6);
sun.position.set(-3, 7, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);
const pieces = new Map(names.map((name) => [name, gltf.getObjectByName(name)]));
const missing = names.filter((name) => !pieces.get(name));
function sheet(size, columns, camera, frame) {
  renderer.setSize(size, size);
  const canvas = document.createElement("canvas");
  canvas.width = columns * size;
  canvas.height = Math.ceil(names.length / columns) * size;
  const context = canvas.getContext("2d");
  names.forEach((name, i) => {
    const piece = pieces.get(name);
    if (!piece) return;
    piece.traverse((node) => { node.castShadow = node.receiveShadow = true; });
    scene.add(piece);
    frame(camera, new THREE.Box3().setFromObject(piece));
    renderer.render(scene, camera);
    context.drawImage(renderer.domElement, (i % columns) * size, Math.floor(i / columns) * size);
    scene.remove(piece);
  });
  return canvas.toDataURL("image/webp", 0.86);
}
const flat = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 30);
const top = sheet(176, 8, flat, (camera) => {
  camera.position.set(0, 12, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
});
const icons = sheet(128, 8, new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40), (camera, box) => {
  const centre = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  camera.left = camera.bottom = -radius * 0.98;
  camera.right = camera.top = radius * 0.98;
  camera.updateProjectionMatrix();
  camera.position.copy(centre).add(new THREE.Vector3(-6, 6.5, 9));
  camera.up.set(0, 1, 0);
  camera.lookAt(centre);
});
window.result = { top, icons, missing };
</script>`;

const server = http.createServer((request, response) => {
  if (request.url === "/") return response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
  const file = request.url.startsWith("/three/") ? path.join(three, request.url.slice(7)) : path.join(folder, "..", request.url);
  fs.readFile(file, (error, data) => {
    if (error) return response.writeHead(404).end();
    response.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "application/octet-stream" }).end(data);
  });
});
await new Promise((resolve) => server.listen(0, resolve));
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
page.on("pageerror", (error) => console.log("page:", error.message));
await page.goto(`http://localhost:${server.address().port}/`);
await page.waitForFunction(() => window.result, null, { timeout: 60000 });
const { top, icons, missing } = await page.evaluate(() => window.result);
for (const [name, url] of Object.entries({ top, icons })) {
  fs.writeFileSync(path.join(folder, `${name}.webp`), Buffer.from(url.split(",")[1], "base64"));
}
if (missing.length > 0) console.log("not in props.glb:", missing.join(", "));
await browser.close();
server.close();
