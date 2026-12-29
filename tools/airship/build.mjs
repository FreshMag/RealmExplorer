// Rebuilds airship/ship.glb and airship/props.glb with Marmor.
//   node tools/airship/build.mjs [ship|props] [--render folder]
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { shipScript } from "./ship.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(here, "..", "..");
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(site, "airship", "data.js"), "utf8"), { window });
fs.writeFileSync(path.join(here, "ship.marmor"), shipScript(window.AirshipData));

const args = process.argv.slice(2);
const renderAt = args.indexOf("--render");
const folder = renderAt >= 0 ? args[renderAt + 1] : null;
const wanted = ["ship", "props"].filter((name) => args.includes(name));

function build(name) {
  const options = ["-y", "marmor-3d@0.8.0", "eval", "--scene", "--out", path.join(site, "airship", `${name}.glb`)];
  if (folder) options.push("--render", path.join(folder, `${name}.png`), "--view", "iso", "--size", "1400");
  options.push(path.join(here, `${name}.marmor`));
  return new Promise((resolve) => {
    execFile("npx", options, { maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      const text = `${stdout}${stderr}`.split("\n").filter((line) => !line.startsWith("npm warn"));
      const notable = error ? text : text.filter((line) => /^OK|WARN|warn|error|lint/i.test(line));
      console.log(`--- ${name}\n${notable.slice(0, 40).join("\n")}`);
      if (error) process.exitCode = 1;
      resolve();
    });
  });
}
await Promise.all((wanted.length > 0 ? wanted : ["ship", "props"]).map(build));
