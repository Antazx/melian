import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

const root = realpathSync(".");
const headings = new Map<string, Set<string>>();
const links: { file: string; href: string }[] = [];

function fail(file: string, reason: string) {
  console.error(`${file}: ${reason}`);
  process.exitCode = 1;
}

const skill = new Bun.Glob(".agents/skills/melian-*/SKILL.md");
const documents = [
  ...new Bun.Glob("**/*.md").scanSync("."),
  ...new Bun.Glob(".agents/skills/melian-*/**/*.md").scanSync({
    cwd: ".",
    dot: true,
  }),
];
for (const file of documents) {
  if (/(^|\/)(node_modules|coverage|dist)\//.test(file)) continue;
  const markdown = readFileSync(file, "utf8");
  if (!markdown.endsWith("\n") || /[ \t]+$/m.test(markdown))
    fail(file, "expected final newline and no trailing whitespace");
  const ids = new Set<string>();
  headings.set(resolve(file), ids);
  let previous = 0;
  // Bun interprets the closing frontmatter delimiter as a Setext heading.
  const body = skill.match(file)
    ? markdown.replace(/^---\r?\n[\w-]+:.*?\r?\n---\r?\n/s, "")
    : markdown;
  Bun.markdown.render(
    body,
    {
      heading(text, { level, id }) {
        if (!text.trim() || level > previous + 1 || (level === 1 && previous))
          fail(file, "expected one title and consecutive heading levels");
        previous = level;
        if (id) ids.add(id);
        return undefined;
      },
      link(_, { href }) {
        links.push({ file, href });
        return undefined;
      },
      image(_, { src }) {
        links.push({ file, href: src });
        return undefined;
      },
    },
    { headings: { ids: true } },
  );
  if (!previous) fail(file, "missing title");
}
if (!headings.has(resolve("README.md"))) fail("README.md", "missing document");

for (const { file, href } of links) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
  try {
    const [url = "", fragment] = href.split("#");
    const path = decodeURIComponent(url.split("?")[0] ?? "");
    if (!href) throw Error();
    const base = path.startsWith("/") ? root : dirname(file);
    const target = path
      ? resolve(base, path.replace(/^\/+/, ""))
      : resolve(file);
    const real = realpathSync(target);
    if (real !== root && !real.startsWith(root + sep)) throw Error();
    if (
      fragment &&
      real.endsWith(".md") &&
      !headings.get(real)?.has(decodeURIComponent(fragment))
    )
      throw Error();
  } catch {
    fail(file, `broken local link ${href}`);
  }
}
