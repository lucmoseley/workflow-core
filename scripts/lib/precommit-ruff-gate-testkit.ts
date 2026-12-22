import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { commandPath } from "./command-path-testkit.ts";
import {
	cutGateFragment,
	registerTempCleanup,
	stagedRepo,
	type TempRepo,
} from "./precommit-gate-harness.js";
import {
	LIB,
	LIB_COMMANDS,
	writeCheckerDelegates,
} from "./precommit-gate-testkit.ts";
import { readStubCalls, writeRuffStub } from "./ruff-testkit.ts";

export const temps = registerTempCleanup();

export const ANCHOR = "check-ruff-introduced.js";

export const gateFragment = () => cutGateFragment(ANCHOR);

export const CHECKER = "scripts/check-ruff-introduced.js";

export const CONFIG_READER = "lib/formatters.js";

const ARGS_FILE = "ruff-args.txt";

const NEEDED = ["sh", "node", ...LIB_COMMANDS];

function linkNeeded(bin: string): void {
	for (const cmd of NEEDED) {
		const abs = commandPath(cmd);
		fs.symlinkSync(abs, path.join(bin, cmd));
	}
}

export function fixture(opts: {
	staged: Record<string, string>;
	committed?: Record<string, string>;
	ruffExit?: number;
	stub?: boolean;
	workflow?: string;
}): TempRepo & { bin: string; isolated: boolean } {
	const repo = stagedRepo(
		"ruff-gate-",
		temps,
		opts.committed ?? {},
		opts.staged,
	);
	const { root } = repo;

	const bin = path.join(root, "stub-bin");
	fs.mkdirSync(bin, { recursive: true });
	if (opts.stub === false) {
		linkNeeded(bin);
	} else {
		writeRuffStub(
			path.join(bin, "ruff"),
			path.join(root, ARGS_FILE),
			opts.ruffExit,
		);
	}
	writeCheckerDelegates(root, [path.basename(CHECKER), CONFIG_READER]);
	if (opts.workflow !== undefined) {
		const workflows = path.join(root, ".github", "workflows");
		fs.mkdirSync(workflows, { recursive: true });
		fs.writeFileSync(path.join(workflows, "lint.yml"), opts.workflow);
	}

	return { ...repo, bin, isolated: opts.stub === false };
}

export function runGate(
	repo: { root: string; bin: string; isolated?: boolean },
	pluginRoot = "",
): {
	code: number;
	output: string;
	args: string[];
	invoked: boolean;
} {
	let code = 0;
	let output = "";
	const script = `exec 2>&1\n${LIB}\n${gateFragment()}\n:\n`;
	const search = repo.isolated
		? repo.bin
		: `${repo.bin}${path.delimiter}${process.env.PATH ?? ""}`;
	try {
		output = execFileSync("sh", ["-c", script], {
			cwd: repo.root,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: search,
				WFC_PLUGIN_ROOT: pluginRoot,
				CLAUDE_PROJECT_DIR: repo.root,
				WFC_RUFF: "",
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string };
		code = err.status ?? 1;
		output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
	}
	const calls = readStubCalls(path.join(repo.root, ARGS_FILE));
	return { code, output, args: calls.flat(), invoked: calls.length > 0 };
}

export const PY = "scripts/thing.py";

export const BODY = "import os\n\nprint(os.getcwd())\n";
