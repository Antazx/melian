import { z } from "zod";
import { lstatSync } from "node:fs";
import {
  guard,
  trackerWait,
  missionFile as file,
  recordTransportFailure,
} from "./authority";

export class TrackerUnavailable extends Error {}
// GitHub returns full resources. Project only the fields in our contract,
// including negative signals such as pull_request, before strict validation.
export function githubFields<T extends z.ZodRawShape>(shape: T) {
  return z.preprocess((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => Object.hasOwn(shape, key)),
    );
  }, z.strictObject(shape));
}

export function api(path: string, pages = false): unknown {
  return request([
    "--method",
    "GET",
    path,
    ...(pages ? ["--paginate", "--slurp"] : []),
  ]);
}

export function graphql(query: string): unknown {
  return request(["graphql", "-f", "query=" + query]);
}

function request(args: string[]): unknown {
  guard(true);
  const retry = trackerWait();
  if (retry && Date.now() < retry.retryAt) throw new TrackerUnavailable();
  const response = Bun.spawnSync(
    ["gh", "api", "--hostname", "github.com", ...args],
    { stdin: "ignore", timeout: 15000 },
  );
  if (response.exitCode !== 0) {
    // Retry only recognizable transport failures. Denials and ambiguous errors stop.
    if (
      response.exitedDueToTimeout ||
      /dial tcp: .*no such host|network is unreachable|connection timed out|i\/o timeout/i.test(
        response.stderr.toString(),
      )
    ) {
      if (lstatSync(file, { throwIfNoEntry: false })) recordTransportFailure();
      throw new TrackerUnavailable();
    }
    throw Error();
  }
  return JSON.parse(response.stdout.toString());
}
