#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { hostRoot } from "./lib/host-root.js";
import { noop } from "./lib/noop.js";
import { buildCostLine, isCostOver, render } from "./lib/read-edges-render.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

function renderCold(root: string) {
	const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "read-edges-cost-"));
	try {
		return render(root, { cacheDir, say: noop }).cost;
	} finally {
		fs.rmSync(cacheDir, { recursive: true, force: true });
	}
}

export const SPEC: CheckSpec = {
	name: "read-edges-cost",
	usage: "node check-read-edges-cost.mts [--json]",
	run(ctx) {
		const root = hostRoot();
		if (!fs.existsSync(path.join(root, EDGES_FILE)))
			ctx.skip(`${EDGES_FILE} is absent: this repo renders no read edges.`);
		const cost = renderCold(root);
		const line = `a cold render's ${buildCostLine(cost)}`;
		if (!isCostOver(cost)) return { okLine: line, data: { cost } };
		ctx.fail("LEXED-PER-READ", line, { cost });
		ctx.say(line);
		return { noun: "read-edges cost finding(s)", data: { cost } };
	},
};

if (import.meta.main) runCheck(SPEC);
