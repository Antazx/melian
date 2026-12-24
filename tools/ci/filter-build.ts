import { dirname } from "node:path";
const manifest = process.env["MELIAN_MANIFEST"];
if (!manifest) throw Error();
const bundle = dirname(manifest) + ".filter.js";
const build = Bun.spawnSync([
  process.execPath,
  "--no-install",
  "--no-env-file",
  "build",
  "src/filter/index.ts",
  "--target=bun",
  "--outfile=" + bundle,
]);
if (!build.success) throw Error();
const smoke = Bun.spawnSync(
  [process.execPath, "--no-install", "--no-env-file", bundle],
  { timeout: 5000 },
);
if (
  !smoke.success ||
  smoke.stdout.toString() !== "Posible fraude\n" ||
  smoke.stderr.length
)
  throw Error();
