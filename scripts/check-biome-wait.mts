#!/usr/bin/env node

import {
	BIOME_WAIT_MS,
	type BiomeWait,
	biomeWaitLogPath,
	CONFIDENCE,
	FALSE_REFUSAL_RATE,
	MAX_BOUNDS_TAIL_RUNS,
	readBiomeWaits,
	tailWait,
} from "./lib/biome-wait-log.mts";
import { caught } from "./lib/caught.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { clopperPearsonFloor } from "./lib/clopper-pearson.mts";
import { hostRoot } from "./lib/host-root.js";

const BOUND = "`BIOME_WAIT_MS` in `scripts/lib/biome-wait-log.mts`";
const PCT = `p${(1 - FALSE_REFUSAL_RATE) * 100}`;
const AT = `at ${CONFIDENCE * 100}%`;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const waitText = (row: BiomeWait) =>
	`${row.outcome === "refused" ? "at least " : ""}${seconds(row.waitedMs)}`;

function resetClause(waits: number, highest: BiomeWait): string {
	if (waits < MAX_BOUNDS_TAIL_RUNS)
		return `${waits} of the ${MAX_BOUNDS_TAIL_RUNS} waits needed before the highest bounds ${PCT} ${AT}`;
	if (highest.outcome === "refused")
		return "the highest wait ran into the bound, so the bound stays";
	return `the highest wait, ${seconds(highest.waitedMs)}, bounds ${PCT} ${AT}: re-set the bound from it, padded`;
}

export const SPEC: CheckSpec = {
	name: "biome-wait",
	usage: "node check-biome-wait.mts [--json]",
	run(ctx) {
		const file = biomeWaitLogPath(hostRoot());
		if (file === null) return ctx.skip("no repository root to read.");
		let read: ReturnType<typeof readBiomeWaits>;
		try {
			read = readBiomeWaits(file);
		} catch (e) {
			return ctx.broken(`${file} would not read: ${caught(e).message}`);
		}
		if (read === null)
			return ctx.skip(
				`no Biome wait recorded at ${file}: the staged check and \`npm run biome\` record one each launch.`,
			);
		if (read.rows.length === 0)
			return ctx.broken(
				`${file} holds ${read.bad} line(s) and none reads as a Biome wait.`,
			);
		const unread = read.rows.filter((r) => r.outcome === "unread").length;
		const lowered = read.rows.filter(
			(r) => r.outcome !== "unread" && r.boundMs !== BIOME_WAIT_MS,
		).length;
		const rows = read.rows.filter(
			(r) => r.outcome !== "unread" && r.boundMs === BIOME_WAIT_MS,
		);
		const setAside = [
			unread > 0 ? `${unread} whose MemAvailable would not read` : "",
			lowered > 0
				? `${lowered} under a bound \`WFC_BIOME_WAIT_MS\` lowered`
				: "",
			read.bad > 0 ? `${read.bad} line(s) that would not read` : "",
		].filter(Boolean);
		const aside =
			setAside.length > 0 ? `; set aside: ${setAside.join(", ")}` : "";
		if (rows.length === 0)
			return ctx.skip(
				`no Biome wait under the ${seconds(BIOME_WAIT_MS)} bound recorded at ${file}${aside}.`,
			);
		const refused = rows.filter((r) => r.outcome === "refused").length;
		const staged = rows.filter((r) => r.route === "staged").length;
		const tail = tailWait(rows);
		const highest = rows.reduce((a, r) => (r.waitedMs > a.waitedMs ? r : a));
		const counts = `${rows.length} Biome wait(s), ${staged} staged`;
		const refusedText = `${refused} ran into the ${seconds(BIOME_WAIT_MS)} bound (${BOUND})`;
		const data = {
			waits: rows.length,
			staged,
			refused,
			unread,
			lowered,
			tailMs: tail.waitedMs,
			tailCensored: tail.outcome === "refused",
			highestMs: highest.waitedMs,
			highestCensored: highest.outcome === "refused",
			boundMs: BIOME_WAIT_MS,
		};
		if (
			clopperPearsonFloor(refused, rows.length, CONFIDENCE) > FALSE_REFUSAL_RATE
		) {
			const line = `${counts}: ${refusedText}, a refusal rate above ${FALSE_REFUSAL_RATE * 100}% ${AT} confidence; the ${PCT} wait is ${waitText(tail)}. Read each refusal's MemAvailable and climb in ${file}: raise the bound only where the waits that launched sit near it, else the load is the cause (workflow-core#7307)${aside}.`;
			ctx.warn("REFUSING", line);
			ctx.say(line);
			return { noun: "Biome wait finding(s)", data };
		}
		const okLine = `the Biome wait bound holds: of ${counts}, the ${PCT} wait is ${waitText(tail)} and ${refusedText}; ${resetClause(rows.length, highest)}${aside}`;
		return { okLine, data: { okLine, ...data } };
	},
};

if (import.meta.main) runCheck(SPEC);
