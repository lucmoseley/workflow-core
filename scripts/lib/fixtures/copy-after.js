const fs = require("node:fs");
const path = require("node:path");
const { watchCalls } = require("./watch-calls.js");

const { COPY_SCRIPT = "", COPY_PLAN = "" } = process.env;

if (COPY_PLAN) {
	/** @type {{ steps: Record<string, string>, from: Record<string, string>, to: string }} */
	const { steps, from, to } = JSON.parse(COPY_PLAN);
	const left = new Map(Object.entries(steps));
	watchCalls(COPY_SCRIPT, (call) => {
		for (const [step, wanted] of left) {
			if (!call.includes(wanted)) continue;
			left.delete(step);
			for (const [name, dir] of Object.entries(from))
				fs.cpSync(dir, path.join(to, step, name), { recursive: true });
		}
	});
}
