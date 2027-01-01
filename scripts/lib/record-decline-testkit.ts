import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { readText } from "./file-read.js";
import { keptSpawn } from "./kept-spawn.js";

export const SCRIPT = path.resolve(__dirname, "..", "record-decline.mts");

export let dir = "";

export const declineDirFixture = () => {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-decline-"));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
};

export const FLAGS = [
	"--path",
	"site/suspects.html",
	"--route",
	"code-review",
	"--finding",
	"Overview columns overflow at 1536 px",
	"--disposition",
	"declined",
	"--reason",
	"the widths meet the ruled minimum",
];

export const run = (args: string[], cwd = dir) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: cwd,
			CLAUDE_CONFIG_DIR: path.join(cwd, "claude-home"),
		},
		encoding: "utf8",
	});

export const register = () =>
	path.join(dir, ".claude", "declines", "register.jsonl");
export const rows = () => {
	const read = readText(register());
	return read.state === "read"
		? read.data
				.split("\n")
				.filter(Boolean)
				.map((l: string) => JSON.parse(l))
		: [];
};
