import fs from "node:fs";
import path from "node:path";
import { type Fixture, kit, run } from "./pick-next-testkit.ts";
import { present } from "./present-testkit.ts";
import { LOG_SUBPATH } from "./warm-fraction-log.js";
import { bodyHash, writeEntry } from "./write-set-cache.js";

export const here = (fx: Fixture, args: string[] = []) =>
	run(fx, args, { ownRepo: true });

export const store = (
	number: number,
	body: string,
	fields: Record<string, unknown> = {},
) =>
	writeEntry(present(kit.repoRoot), {
		issue: number,
		bodyHash: bodyHash(body),
		writeSet: ["scripts/a.js"],
		trackedAtDerive: [],
		sizeBand: "M",
		gist: "what it does",
		...fields,
	});

export const readLog = () =>
	fs
		.readFileSync(path.join(present(kit.repoRoot), LOG_SUBPATH), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
