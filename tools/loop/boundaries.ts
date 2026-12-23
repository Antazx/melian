import { literalImports } from "./imports";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import ts from "typescript";

// Check every tool source, including tests and helpers. An import chain
// into the product must cross this boundary at least once.
const tools = realpathSync(process.cwd());
const root = dirname(tools);
const modules = join(root, "node_modules");
const standalone = process.argv[2] === "--standalone";

function checkImport(file: string, name: string) {
  const resolved = Bun.resolveSync(name, dirname(file));
  if (
    resolved === "bun" ||
    resolved.startsWith("bun:") ||
    resolved.startsWith("node:")
  )
    return;
  checkPath(resolved);
}

function checkPath(resolved: string) {
  const path = realpathSync(resolved);
  if (path.startsWith(tools + sep)) return;
  if (standalone) throw Error();
  if (
    path === join(root, "package.json") ||
    path === join(root, "package-lock.json") ||
    path.startsWith(modules + sep)
  )
    return;
  throw Error();
}

function checkSource(file: string) {
  if (!realpathSync(file).startsWith(tools + sep)) throw Error();
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  for (const reference of source.referencedFiles) {
    checkImport(file, join(dirname(file), reference.fileName));
  }
  for (const reference of source.typeReferenceDirectives) {
    const { resolvedTypeReferenceDirective } = ts.resolveTypeReferenceDirective(
      reference.fileName,
      file,
      {},
      ts.sys,
    );
    if (!resolvedTypeReferenceDirective?.resolvedFileName) throw Error();
    checkPath(resolvedTypeReferenceDirective.resolvedFileName);
  }
  for (const name of literalImports(source)) checkImport(file, name);
}

try {
  const files = ts.sys.readDirectory(
    tools,
    [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    ["**/node_modules/**"],
  );
  if (!files.length) throw Error();
  for (const file of files) checkSource(file);
} catch {
  console.error("tool-import-outside-boundary");
  process.exitCode = 1;
}
