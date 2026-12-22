import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { runInProcess } from "./run-in-process.js";
import { buildBashCall } from "./transcript-testkit.ts";

export const SCRIPT = path.resolve(__dirname, "..", "lost-deny-rates.js");

const made: string[] = [];

export const tempDir = (prefix: string) => {
	const d = mkdtempSync(join(tmpdir(), prefix));
	made.push(d);
	return d;
};

export let corpusDir: string;

beforeAll(() => {
	corpusDir = tempDir("ldr-corpus-");
});

afterAll(() => {
	for (const d of made) rmSync(d, { recursive: true, force: true });
});

export const SETTINGS = {
	hooks: {
		PreToolUse: [
			{
				matcher: "Bash",
				hooks: [{ command: "scripts/denier.sh", if: "Bash(git *)" }],
			},
		],
	},
};

const NEEDLES = {
	guards: {
		"denier.sh": {
			needles: [
				{ id: "d1", kind: "deny", text: "REFUSED" },
				{ id: "d2", kind: "deny", text: "not on this branch" },
				{ id: "w1", kind: "warn", text: "you may want to" },
			],
		},
		"warner.sh": { needles: [{ id: "w", kind: "deny", text: "never read" }] },
	},
};

export function buildFixtureRoot(
	settings: unknown,
	needles: unknown = NEEDLES,
) {
	const root = tempDir("ldr-fixture-");
	writeSelfPlugin(root, settings);
	mkdirSync(join(root, "scripts"));
	for (const [name, body] of Object.entries({
		"denier.sh": 'echo \'{"permissionDecision":"deny"}\'',
		"warner.sh": 'echo \'{"additionalContext":"hm"}\'',
		"post.sh": "",
		"other.sh": "",
	}))
		addGuard(root, name, body);
	if (needles !== null)
		writeFileSync(
			join(root, "scripts", "guard-fire-needles.json"),
			JSON.stringify(needles),
		);
	return root;
}

export function writeSelfPlugin(root: string, body: unknown) {
	mkdirSync(join(root, "self-plugin", "hooks"), { recursive: true });
	writeFileSync(
		join(root, "self-plugin", "hooks", "hooks.json"),
		typeof body === "string" ? body : JSON.stringify(body),
	);
}

export function addGuard(root: string, name: string, body: string) {
	writeFileSync(join(root, "scripts", name), `#!/bin/bash\n${body}\n`);
}

export const ROOT = buildFixtureRoot(SETTINGS);

export function cli(root: string, records: unknown[], ...args: string[]) {
	const dir = tempDir("ldr-cli-corpus-");
	writeFileSync(
		join(dir, "t.jsonl"),
		records
			.map(
				(record) =>
					`${typeof record === "string" ? record : JSON.stringify(record)}\n`,
			)
			.join(""),
	);
	const r = runInProcess(SCRIPT, ["--dir", dir, ...args], {
		env: {
			WFC_LOST_DENY_ROOT: root,
			CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
		},
	});
	return { ...r, json: () => JSON.parse(r.stdout) };
}

export interface Row {
	guard: string;
	lost: number;
	denies: number;
	spoke: number;
	population: number | null;
	unknown: string | null;
	cannotDeny: boolean;
	noDenyNeedle: boolean;
	lossPct: number | null;
	ratePct: number | null;
	rateLowPct: number | null;
	rateHighPct: number | null;
	expected: number | null;
	expectedLow: number | null;
	expectedHigh: number | null;
}

export function reportAt(root: string, records: unknown[], ...args: string[]) {
	const r = cli(root, records, "--json", ...args);
	expect(r.status).toBe(0);
	const body = r.json() as { corpus: Record<string, unknown>; rows: Row[] };
	const row = (guard = "denier.sh") => {
		const found = body.rows.find((x) => x.guard === guard);
		if (!found) throw new Error(`no row for ${guard}`);
		return found;
	};
	return { ...body, row };
}

export const report = (records: unknown[], ...args: string[]) =>
	reportAt(ROOT, records, ...args);

export function text(root: string, records: unknown[], ...args: string[]) {
	const r = cli(root, records, ...args);
	expect(r.status).toBe(0);
	return r.stdout;
}

export function buildLostRecord(guard: string, toolUseID: string, at: string) {
	return {
		type: "user",
		timestamp: at,
		attachment: {
			type: "hook_cancelled",
			hookEvent: "PreToolUse",
			command: `bash scripts/${guard}`,
			toolUseID,
		},
	};
}

export function buildDenyRecord(
	uuid: string,
	resultText: string,
	at = "2026-09-01T00:00:00.000Z",
	toolUseId: string | null = `tu-${uuid}`,
) {
	return {
		type: "user",
		uuid,
		timestamp: at,
		message: {
			content: [
				{
					type: "tool_result",
					is_error: true,
					...(toolUseId === null ? {} : { tool_use_id: toolUseId }),
					content: resultText,
				},
			],
		},
	};
}

export const callRecord = (command: string, at = "2026-09-01T00:00:00.000Z") =>
	buildBashCall(command, "t1", { timestamp: at });
