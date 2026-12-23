import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import ts from "typescript";

// Check every tool source, including tests and helpers. An import chain
// into the product must cross this boundary at least once.
const tools = realpathSync(process.cwd());
const root = dirname(tools);
const modules = join(root, "node_modules");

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
  if (
    path === join(root, "package.json") ||
    path === join(root, "package-lock.json")
  )
    return;
  if (!path.startsWith(tools + sep) && !path.startsWith(modules + sep))
    throw Error();
}

function isLoader(expression: ts.Expression) {
  if (expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(expression)) return expression.text === "require";
  if (ts.isPropertyAccessExpression(expression))
    return expression.name.text === "require";
  return (
    ts.isElementAccessExpression(expression) &&
    ts.isStringLiteralLike(expression.argumentExpression) &&
    expression.argumentExpression.text === "require"
  );
}

function checkSource(file: string) {
  if (!realpathSync(file).startsWith(tools + sep)) throw Error();
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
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
    } else if (ts.isCallExpression(node) && isLoader(node.expression)) {
      literal(node.arguments[0]);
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
