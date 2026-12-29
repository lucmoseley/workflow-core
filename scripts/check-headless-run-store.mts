#!/usr/bin/env node

import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { RunRecordRefusedError, readStore } from "./lib/headless-runs.js";

export const SPEC: CheckSpec = {
	name: "headless-run-store",
	usage: "node check-headless-run-store.mts [--json] [--warn]",
	run(ctx) {
		let store: ReturnType<typeof readStore>;
		try {
			store = readStore();
		} catch (err) {
			if (!(err instanceof RunRecordRefusedError)) throw err;
			ctx.fail(
				"REFUSED-RUN",
				`${err.message}, so every reader of the store refuses: admission gives no slot until it is fixed or its run ends.`,
				{ file: err.file },
				`REFUSED-RUN\t${err.message}`,
			);
			return { noun: "headless run store refusal", count: 1 };
		}
		const { runs, skipped } = store;
		for (const why of skipped)
			ctx.warn(
				"MALFORMED-RUN",
				`${why}; its run has ended. Fix or delete it.`,
				{ why },
				`MALFORMED-RUN\t${why}`,
			);
		if (ctx.findings.length === 0)
			return { okLine: `all ${runs.length} headless run record(s) read.` };
		return { noun: "malformed headless run record(s)", count: skipped.length };
	},
};

if (import.meta.main) runCheck(SPEC);
