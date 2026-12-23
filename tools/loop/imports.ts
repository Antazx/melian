import ts from "typescript";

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

// Keep the syntax walk independent of each caller's resolution and trust policy.
export function literalImports(source: ts.SourceFile): string[] {
  const names: string[] = [];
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
    names.push(value.text);
  }
  visit(source);
  return names;
}
