import fs from "node:fs";
import path from "node:path";
import { now } from "./clock.js";
import { machineMarkerPath } from "./machine-marker.js";

// guess, workflow-core#8154: two weekly run cycles, docs/practice/monitoring-and-alerting.md
export const ALARM_DAYS = 14;

export const stampPath = () =>
	machineMarkerPath("none-reread-runs.jsonl", process.env);

function appendStamp(row: { installed?: true }) {
	const file = stampPath();
	const date = new Date(now()).toISOString();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify({ date, ...row })}\n`);
}

export const stampRun = () => appendStamp({});

export function seedStamp() {
	if (!fs.existsSync(stampPath())) appendStamp({ installed: true });
}
