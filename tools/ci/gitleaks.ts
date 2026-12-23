import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function verifiedScanner(): string {
  const scanner = resolve(".melian-tools/gitleaks");
  const digest = createHash("sha256")
    .update(readFileSync(scanner))
    .digest("hex");
  if (
    digest !==
    "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f"
  )
    throw Error();

  return scanner;
}
