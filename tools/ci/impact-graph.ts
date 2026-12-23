import { literalImports } from "../loop/imports";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { git } from "./manifest";

const source = /\.[cm]?tsx?$/;
const globalInput =
  /^(?:tools\/ci\/|tools\/loop\/(?:boundaries|imports|delivery)\.ts$|\.github\/|bootstrap\.sh$)|(?:^|\/)(?:package(?:-lock)?\.json|tsconfig\.json|migrations|events?|images|build|runtime)(?:[./]|$)|\.config\./;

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
  return names.concat(literalImports(file));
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

export function directScope(files: string[]): {
  components: string[];
  unknown: boolean;
} {
  const components = new Set<string>();
  let unknown = !files.length;
  for (const path of files) {
    const name = owner(path);
    if (name) components.add(name);
    // The hosted regression reads the integrity recipe as an input.
    if (globalInput.test(path) || path === "docs/pull-requests.md")
      components.add("global");
    else if (!name) unknown = true;
  }
  return { components: [...components].sort(), unknown };
}

export function componentScope(
  components: string[],
): "documentation" | "loop" | "functional" {
  if (components.some((name) => name !== "docs" && name !== "tools/loop"))
    return "functional";
  return components.includes("tools/loop") ? "loop" : "documentation";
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
  const direct = directScope(files);
  const components = new Set(direct.components);
  if (components.has("global"))
    return { components: direct.components, reason: "global-input" };
  if (
    direct.unknown ||
    files.some((path) => owner(path) !== "docs" && !existsSync(path))
  )
    return { components: direct.components, reason: "ambiguous" };
  try {
    const graph = dependencies();
    for (const name of components)
      for (const next of graph.get(name) ?? []) components.add(next);
    const affected = [...components].sort();
    return { components: affected, reason: componentScope(affected) };
  } catch {
    return { components: [...components].sort(), reason: "ambiguous" };
  }
}
