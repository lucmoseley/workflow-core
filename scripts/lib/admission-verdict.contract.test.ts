// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAdmissionVerdict } from "./admission.js";
import {
	buildIsolatedEnv,
	SELF,
	writeHostRepo,
	writeProcRoot,
} from "./admission-testkit.ts";
import { ADMISSION_VERDICT } from "./admission-verdict-fake.ts";
import { buildAgentsBranch, buildJobRow } from "./agents-stop-fake.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import { buildMeminfo } from "./meminfo-fake.ts";
import { writePsStub } from "./ps-stub.ts";
import { FREE_SLOT_ARGS } from "./refill-tick-core.js";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "..", "admission.js");

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "admission-verdict-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = (name: string) => path.join(dir, name);

const write = (name: string, body: string, mode = 0o644) => {
	fs.mkdirSync(path.dirname(at(name)), { recursive: true });
	fs.writeFileSync(at(name), body, { mode });
	return at(name);
};

function realVerdict() {
	const host = writeHostRepo(dir, {});
	const claude = writeClaudeStub(at("claude"), [
		buildAgentsBranch([
			buildJobRow("self", "working", { sessionId: SELF, cwd: host, pid: 701 }),
			buildJobRow("neighbour", "working", { cwd: host, pid: 702 }),
		]),
	]);
	const r = runInProcess(SCRIPT, FREE_SLOT_ARGS, {
		env: {
			...process.env,
			...buildIsolatedEnv(dir),
			HOME: dir,
			CLAUDE_PROJECT_DIR: host,
			WFC_MEMINFO: write(
				"meminfo",
				buildMeminfo({
					availableMb: 8192,
					swapTotalMb: 2048,
					swapFreeMb: 2048,
				}),
			),
			WFC_PS: writePsStub(dir, ["claude /usr/bin/claude"]),
			WFC_CLAUDE_BIN: claude,
			WFC_PROC: writeProcRoot(dir, {
				pss: { "701": 600 * 1024, "702": 600 * 1024 },
			}),
		},
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return JSON.parse(r.stdout);
}

function shape(value: unknown, prefix = ""): Record<string, string> {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return { [prefix]: value === null ? "null" : typeof value };
	return Object.assign(
		{},
		...Object.entries(value).map(([k, v]) =>
			shape(v, prefix ? `${prefix}.${k}` : k),
		),
	);
}

describe("the admission stub's verdict against the real admission.js (#3331)", () => {
	it("carries only fields the real verdict prints, each of the real type", () => {
		const real = shape(realVerdict());
		const fake = shape(ADMISSION_VERDICT);
		expect(Object.keys(fake).length).toBeGreaterThan(0);
		for (const [field, type] of Object.entries(fake))
			expect({ field, type: real[field] }).toEqual({ field, type });
	});
});

describe("parseAdmissionVerdict (#6235)", () => {
	const parse = (v: unknown) => parseAdmissionVerdict(JSON.stringify(v));

	it("reads the real verdict and the stub's", () => {
		expect(parse(realVerdict()).ok).toBe(true);
		expect(parse(ADMISSION_VERDICT).slots).toBe(ADMISSION_VERDICT.slots);
	});

	it("names a refused verdict's own error", () => {
		expect(() => parse({ ok: false, error: "memory unreadable" })).toThrow(
			"not ok: memory unreadable",
		);
	});

	const { memory } = ADMISSION_VERDICT;
	it.each([
		["no slots", { slots: undefined }],
		["no memory slots", { memorySlots: undefined }],
		["no held list", { held: undefined }],
		["a held entry that is no object", { held: [null] }],
		["no load reading", { load: undefined }],
		["no CPU reading", { cpu: undefined }],
		["no memory breakdown", { memory: undefined }],
		["no live row", { memory: { ...memory, live: undefined } }],
		["no unlisted row", { memory: { ...memory, unlisted: undefined } }],
	])("refuses a verdict with %s, so it reads as unread (#3531)", (_, over) => {
		expect(() => parse({ ...ADMISSION_VERDICT, ...over })).toThrow(
			"a field the refill loop reads is missing or mistyped",
		);
	});
});
