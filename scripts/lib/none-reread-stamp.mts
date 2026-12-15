import fs from "node:fs";
import path from "node:path";
import { machineMarkerPath } from "./machine-marker.js";

// guess, #8154: two weekly run cycles, docs/practice/monitoring-and-alerting.md
export const ALARM_DAYS = 14;

export const stampPath = () =>
	machineMarkerPath("none-reread-runs.jsonl", process.env);

function appendStamp(row: { date: string; installed?: true }) {
	const file = stampPath();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
}

export const stampRun = (date: string) => appendStamp({ date });

export function seedStamp(date: string) {
	if (!fs.existsSync(stampPath())) appendStamp({ date, installed: true });
}
