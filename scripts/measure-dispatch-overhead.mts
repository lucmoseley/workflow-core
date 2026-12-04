#!/usr/bin/env node
import { flagValue, parseOrExit } from "./lib/cli-args.js";
import {
	buildBashCWordsCommand,
	measureCores,
	measureStages,
	parseByteCount,
	parseBytesFlag,
	STAGE_SIZES,
	timed,
	WARM_BYTES,
} from "./lib/dispatch-stages.mts";
import { HOOK_GIT_TIMEOUT_MS } from "./lib/git.js";
import { hostRoot } from "./lib/host-root.js";
import { writeFd } from "./lib/write-fd.js";

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage:
			"usage: node scripts/measure-dispatch-overhead.mts [--sizes <bytes,bytes,...>] [--cores [--bytes <bytes>]]",
		flags: { "--sizes": "value", "--cores": "boolean", "--bytes": "value" },
	});
	if (flags["--cores"]) {
		reportCores(flagValue(flags, "--bytes"));
		return;
	}
	if (flagValue(flags, "--bytes") !== undefined) {
		writeFd(2, "--bytes sizes the --cores payload; pass --cores with it\n");
		process.exitCode = 2;
		return;
	}
	const sizes =
		flagValue(flags, "--sizes")?.split(",").map(parseByteCount) ?? STAGE_SIZES;
	if (!sizes.every((n) => n !== undefined)) {
		writeFd(2, "--sizes takes positive whole byte counts, comma-separated\n");
		process.exitCode = 2;
		return;
	}
	measureStages(WARM_BYTES, "warm");
	const gitMs = timed(() =>
		hostRoot(process.cwd(), { timeoutMs: HOOK_GIT_TIMEOUT_MS }),
	);
	const lines = [
		`git spawns (hostRoot, once per call): ${gitMs.toFixed(1)} ms`,
	];
	for (const size of sizes) {
		const { bytes, parseMs, admitMs } = measureStages(size);
		lines.push(
			`${bytes} B payload: parse ${parseMs.toFixed(1)} ms, if-matching ${admitMs.toFixed(1)} ms`,
		);
	}
	writeFd(1, `${lines.join("\n")}\n`);
}

function reportCores(bytesFlag: string | undefined) {
	const bytes = parseBytesFlag(bytesFlag);
	if (bytes === undefined) {
		writeFd(2, "--bytes takes a positive whole byte count\n");
		process.exitCode = 2;
		return;
	}
	const { admitMs, cores, verdict } = measureCores(
		buildBashCWordsCommand(bytes),
	);
	const total = cores.reduce((sum, c) => sum + c.decideMs, 0);
	const rows = cores.map((c) => ({ ms: c.decideMs.toFixed(0), name: c.name }));
	const width = Math.max(0, ...rows.map((r) => r.ms.length));
	const lines = [
		`${bytes} B bash -c payload: admission ${admitMs.toFixed(0)} ms, ${cores.length} cores' decide ${total.toFixed(0)} ms, verdict ${verdict ?? "none"}`,
		...rows.map((r) => `${r.ms.padStart(width)} ms  ${r.name}`),
	];
	writeFd(1, `${lines.join("\n")}\n`);
}

if (import.meta.main) main();
