import { relative } from "node:path";
import type { z } from "zod";
import { counts, safetyCases } from "./manifest";

// Ask the system XML parser for numeric results only. Never return names,
// diagnostics, paths or failure details from the untrusted report.
const valid = `/testsuites[@name='bun test'] and
 not(//testsuites/@*[not(name()='name' or name()='tests' or name()='assertions' or
   name()='failures' or name()='skipped' or name()='time')]) and
 not(//testsuite/@*[not(name()='name' or name()='file' or name()='tests' or
   name()='assertions' or name()='failures' or name()='skipped' or
   name()='time' or name()='hostname')]) and
 not(//testcase/@*[not(name()='name' or name()='classname' or name()='time' or
   name()='file' or name()='line' or name()='assertions')]) and
 not(//failure/@*[name()!='type'] | //skipped/@*) and
 not(//text()[normalize-space()]) and
 not(//testsuites/*[not(self::testsuite)]) and
 not(//testsuite/*[not(self::testsuite or self::testcase)]) and
 not(//testcase/*[not(self::failure or self::skipped) or *]) and
 not(//testcase[count(*)>1 or not(@file=../@file) or not(@assertions>=0)]) and
 not(//testsuite[not(@file) or (parent::testsuite and not(@file=../@file))]) and
 not(/testsuites/testsuite[@file=preceding-sibling::testsuite/@file]) and
 not(//*[self::testsuites or self::testsuite][not(
  @tests=count(.//testcase) and @failures=count(.//testcase/failure) and
  @skipped=count(.//testcase/skipped) and @assertions=sum(.//testcase/@assertions))])`;
function measures(path: string) {
  return [
    `count(${path}[not(*)])`,
    `count(${path}/failure)`,
    `count(${path}/skipped)`,
  ];
}

export function parseJUnit(
  xml: string,
  files: string[],
  cwd: string,
): z.infer<typeof counts> {
  if (
    !xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n') ||
    xml.includes("<!") ||
    xml.includes("\0")
  )
    throw Error();
  let checks = valid;
  for (const { id, file } of safetyCases) {
    if (!files.includes(file)) continue;
    if (!/^[a-z-]+$/.test(id)) throw Error();
    const matches = `//testcase[@file='${relative(cwd, file)}' and @name='${id}']`;
    checks += ` and (/testsuites/@failures>0 or
      (count(${matches})=1 and ${matches}[not(*) and @assertions>0]))`;
  }
  const fields = [`boolean(${checks})`, ...measures("//testcase")];
  const known: string[] = [];
  for (const file of files) {
    const local = relative(cwd, file);
    if (!/^[a-zA-Z0-9_./-]+$/.test(local)) throw Error();
    const selected = `@file='${local}'`;
    known.push(selected);
    fields.push(...measures(`//testcase[${selected}]`));
  }
  // Aggregate discovered tests outside the declared list without exposing their paths.
  fields.push(...measures(`//testcase[not(${known.join(" or ")})]`));
  const result = Bun.spawnSync(
    [
      "/usr/bin/xmllint",
      "--nonet",
      "--xpath",
      `concat(${fields.join(",',',")})`,
      "-",
    ],
    {
      stdin: Buffer.from(xml),
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin" },
      timeout: 5000,
    },
  );
  const values = result.stdout.toString().trim().split(",");
  if (
    !result.success ||
    values.length !== fields.length ||
    values.shift() !== "true"
  )
    throw Error();
  function takeCounts() {
    return {
      passed: Number(values.shift()),
      failed: Number(values.shift()),
      skipped: Number(values.shift()),
    };
  }
  return counts.parse({
    ...takeCounts(),
    byFile: files.map((file) => ({ file, ...takeCounts() })),
    additional: takeCounts(),
  });
}
