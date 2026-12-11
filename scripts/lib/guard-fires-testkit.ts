import path from "node:path";
import { dataOrThrow, readJson } from "./file-read.js";
import { subjectsFor, transcriptFires } from "./guard-fires.js";

const ROOT = path.resolve(__dirname, "..", "..");
type Needles = Parameters<typeof subjectsFor>[0];
type Settings = Parameters<typeof subjectsFor>[1];

export const buildDenyRecord = (text: string, isError = true) => ({
	type: "user",
	uuid: "u1",
	timestamp: "2026-08-17T13:22:14.026Z",
	message: {
		role: "user",
		content: [{ type: "tool_result", content: text, is_error: isError }],
	},
});

export function denyFires(reason: string): string[] {
	const subjects = subjectsFor(
		dataOrThrow(
			readJson(path.join(ROOT, "scripts/guard-fire-needles.json")),
		) as Needles,
		dataOrThrow(
			readJson(path.join(ROOT, "self-plugin/hooks/hooks.json")),
		) as Settings,
	);
	return transcriptFires(
		JSON.stringify(buildDenyRecord(reason)),
		subjects,
		"main",
	).map((f: { subject: string; needle: string }) => `${f.subject}/${f.needle}`);
}
