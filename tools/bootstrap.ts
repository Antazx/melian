import lock from "../package-lock.json";

// The shell verifies the whole lock before Bun reads any URLs or paths.
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!("integrity" in entry) || path === "node_modules/@oven/bun-darwin-aarch64") continue;
  const digest = Buffer.from(entry.integrity.slice("sha512-".length), "base64");
  console.log(path, entry.resolved, digest.toString("hex"));
}
