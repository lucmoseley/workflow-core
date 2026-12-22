#!/usr/bin/env node
import { catchSignals } from "./hook-entry.js";
import { type RowRan, runRow } from "./precommit-dispatch.js";
import { load } from "./precommit-dispatch-ports.js";
import { GATES } from "./precommit-gates.js";
import { ROW_END } from "./precommit-row-end.mts";
import { writeFd } from "./write-fd.js";

const interrupted = catchSignals();

async function judge(id: unknown): Promise<RowRan> {
	const row = GATES.find((g) => g.id === id);
	if (!row) throw new Error(`no pre-commit gate is named ${String(id)}`);
	const ran = await runRow(row, {
		load,
		timing: process.env.WFC_ROW_TIMING === "1",
	});
	return { ...ran, stopped: await interrupted() };
}

async function endingWhereItNeverSettles<T>(judging: Promise<T>): Promise<T> {
	process.channel?.unref();
	const verdict = await judging;
	process.channel?.ref();
	return verdict;
}

process.on("message", async (id) => {
	const ran = await endingWhereItNeverSettles(judge(id));
	for (const fd of [1, 2]) writeFd(fd, ROW_END);
	process.send?.(ran);
});
process.on("disconnect", () => process.exit());
