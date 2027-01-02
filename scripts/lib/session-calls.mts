import fs from "node:fs";
import path from "node:path";
import type { SessionCalls } from "./finding-route.mts";
import { isObject } from "./json-shape.mts";
import { parseJsonlRow } from "./jsonl.js";
import { projectDirs } from "./project-dirs.js";

const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function readFiles(dir: string, session: string) {
	const sub = path.join(dir, session, "subagents");
	const subs = fs.existsSync(sub)
		? fs
				.readdirSync(sub)
				.filter((f) => f.endsWith(".jsonl"))
				.map((f) => path.join(sub, f))
		: [];
	const main = path.join(dir, `${session}.jsonl`);
	return [...(fs.existsSync(main) ? [main] : []), ...subs];
}

function tallyCalls(row: unknown, into: SessionCalls) {
	if (!isObject(row) || row.type !== "assistant") return;
	const content = isObject(row.message) ? row.message.content : null;
	if (!Array.isArray(content)) return;
	for (const part of content) {
		if (!isObject(part) || part.type !== "tool_use" || !isObject(part.input))
			continue;
		const { command, file_path, notebook_path } = part.input;
		if (part.name === "Bash" && typeof command === "string")
			into.commands.push(command);
		const file = file_path ?? notebook_path;
		if (EDITS.has(String(part.name)) && typeof file === "string")
			into.edited.push(file);
	}
}

export function readSessionCalls(
	session: string,
	dirs: string[] = projectDirs(),
): SessionCalls | null {
	const files = dirs.flatMap((d) => readFiles(d, session));
	if (files.length === 0) return null;
	const calls: SessionCalls = { commands: [], edited: [] };
	for (const file of files)
		for (const line of fs.readFileSync(file, "utf8").split("\n"))
			if (line.includes('"tool_use"')) tallyCalls(parseJsonlRow(line), calls);
	return calls;
}
