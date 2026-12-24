import { dirname } from "node:path";
const manifest = process.env["MELIAN_MANIFEST"];
if (!manifest) throw Error();
const bundle = dirname(manifest) + ".filter.js";
const build = await Bun.build({
  entrypoints: ["./src/filter/index.ts"],
  root: process.cwd(),
  target: "bun",
});
const [entry] = build.outputs;
if (!build.success || build.outputs.length !== 1 || !entry) throw Error();
await Bun.write(bundle, entry);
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
