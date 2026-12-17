import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { caught, orFallback } from "./caught.js";
import { configDir } from "./config-dir.js";
import { dataOrNull, readJson } from "./file-read.js";
import { gh } from "./gh.js";
import type { IssueView, PlacementPorts } from "./issue-placement.mts";
import { asObject, objectsIn } from "./json-shape.mts";

const nameOf = (v: Record<string, unknown> | null) =>
	typeof v?.name === "string" ? v.name : "";

function readSessionName(session: string) {
	const jobDir = process.env.CLAUDE_JOB_DIR;
	const job = jobDir
		? nameOf(asObject(dataOrNull(readJson(path.join(jobDir, "state.json")))))
		: "";
	if (job || !session) return job;
	// workflow-core#2095
	const dir = path.join(configDir(), "sessions");
	const files = orFallback((): string[] => fs.readdirSync(dir), []);
	for (const f of files) {
		if (!f.endsWith(".json")) continue;
		const entry = asObject(dataOrNull(readJson(path.join(dir, f))));
		if (entry?.sessionId === session && nameOf(entry)) return nameOf(entry);
	}
	return "";
}

function readIssueView(
	n: string,
	fields: string,
	timeoutMs: number,
): IssueView | null {
	const parsed: unknown = orFallback(
		(): unknown =>
			JSON.parse(
				gh(["issue", "view", n, "--json", fields], {
					timeout: timeoutMs,
				}),
			),
		null,
	);
	const view = asObject(parsed);
	if (!view) return null;
	return {
		title: typeof view.title === "string" ? view.title : "",
		labels: objectsIn(view.labels).map(nameOf).filter(Boolean),
	};
}

function claimFirstInPrompt(promptId: string) {
	const marker = path.join(
		os.tmpdir(),
		`place-new-issue.${promptId.replace(/[^A-Za-z0-9_.-]/g, "_")}`,
	);
	try {
		fs.writeFileSync(marker, "", { flag: "wx" });
	} catch (e) {
		return caught(e).code !== "EEXIST";
	}
	return true;
}

export const buildHostPorts = (): PlacementPorts => ({
	viewIssue: readIssueView,
	sessionName: readSessionName,
	claimFirstInPrompt,
});
