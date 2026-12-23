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

function requireArgument(node: ts.Node) {
  let loader = node;
  if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    loader = node.parent;
  while (
    ts.isParenthesizedExpression(loader.parent) ||
    ts.isNonNullExpression(loader.parent) ||
    ts.isAsExpression(loader.parent) ||
    ts.isTypeAssertionExpression(loader.parent) ||
    ts.isSatisfiesExpression(loader.parent)
  )
    loader = loader.parent;
  // Aliasing a loader loses the link between the import and its argument.
  const call = loader.parent;
  if (!ts.isCallExpression(call) || call.expression !== loader) throw Error();
  return call.arguments[0];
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
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) literal(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) {
      literal(node.expression);
    } else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) throw Error();
      literal(node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      literal(node.arguments[0]);
    } else if (
      (ts.isIdentifier(node) && node.text === "require") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "require")
    ) {
      literal(requireArgument(node));
    }
    ts.forEachChild(node, visit);
  }
  function literal(value: ts.Node | undefined) {
    if (!value || !ts.isStringLiteralLike(value)) throw Error();
    checkImport(file, value.text);
  }
  visit(source);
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
