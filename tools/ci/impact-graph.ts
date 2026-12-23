import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { git } from "./manifest";

const source = /\.[cm]?tsx?$/;
const global =
  /^(?:tools\/ci\/|\.github\/|bootstrap\.sh$)|(?:^|\/)(?:package(?:-lock)?\.json|tsconfig\.json|migrations|events?|images|build|runtime)(?:[./]|$)|\.config\./;

function owner(path: string) {
  if (
    /^(?:README|GLOSSARY|docs\/.+|tools\/loop\/(?:README|PILOT))\.md$/s.test(
      path,
    )
  )
    return "docs";
  if (path.startsWith("tools/loop/") && source.test(path)) return "tools/loop";
  const name = /^(?:src|tests|fixtures|contracts)\/([a-z][a-z0-9-]*)\//.exec(
    path,
  )?.[1];
  if (!name || name === "docs" || name === "global") return undefined;
  if (
    source.test(path) ||
    /^(?:fixtures|contracts)\/.+\.(?:json|txt|eml)$/.test(path)
  )
    return name;
  return undefined;
}

// Read syntax only. Never import or execute the changed source.
function imports(path: string): string[] {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  if (file.typeReferenceDirectives.length) throw Error();
  const names = file.referencedFiles.map((ref) => "./" + ref.fileName);
  function literal(value: ts.Node | undefined) {
    if (!value || !ts.isStringLiteralLike(value)) throw Error();
    names.push(value.text);
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) literal(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) literal(node.expression);
    else if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) throw Error();
      literal(node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      literal(node.arguments[0]);
    } else if (ts.isIdentifier(node) && node.text === "require") {
      const call = node.parent;
      if (!ts.isCallExpression(call) || call.expression !== node) throw Error();
      literal(call.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return names;
}

function dependencies() {
  const graph = new Map<string, Set<string>>();
  function connect(from: string, to: string) {
    const edges = graph.get(from) ?? new Set<string>();
    edges.add(to);
    graph.set(from, edges);
  }
  const paths = git(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ).split("\0");
  for (const path of paths) {
    const from = owner(path);
    if (!from || !source.test(path)) continue;
    for (const name of imports(path)) {
      const resolved = Bun.resolveSync(name, dirname(resolve(path)));
      if (
        resolved === "bun" ||
        resolved.startsWith("bun:") ||
        resolved.startsWith("node:")
      )
        continue;
      const target = relative(".", resolved);
      if (
        target.startsWith("node_modules/") ||
        target.startsWith("tools/loop/node_modules/")
      )
        continue;
      const to = owner(target);
      if (!to) throw Error();
      connect(from, to);
      connect(to, from);
    }
  }
  return graph;
}

export function classify(files: string[]): {
  components: string[];
  reason:
    | "global-input"
    | "documentation"
    | "ambiguous"
    | "functional"
    | "loop";
} {
  if (files.some((path) => global.test(path)))
    return { components: ["global"], reason: "global-input" };
  const components = new Set<string>();
  try {
    if (!files.length) throw Error();
    for (const path of files) {
      const name = owner(path);
      if (!name || (name !== "docs" && !existsSync(path))) throw Error();
      components.add(name);
    }
    if (components.size === 1 && components.has("docs"))
      return { components: ["docs"], reason: "documentation" };
    const graph = dependencies();
    for (const name of components)
      for (const next of graph.get(name) ?? []) components.add(next);
    const loopOnly = [...components].every(
      (name) => name === "tools/loop" || name === "docs",
    );
    return {
      components: [...components].sort(),
      reason: loopOnly ? "loop" : "functional",
    };
  } catch {
    return { components: [...components].sort(), reason: "ambiguous" };
  }
}
