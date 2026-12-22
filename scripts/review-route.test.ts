// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { runCore } from "./lib/guard-core-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import routing from "./lib/model-routing.json" with { type: "json" };

const SCRIPT = path.join(__dirname, "review-route.mts");
const BURN_FIELDS = 'model: "fable"\neffort: "low"\n';
const BURN_ROUTE = { model: "fable", effort: "low" };
const BURN_ROW = { to: "fable", effort: "low" };

let dir: string;
let project: string;
let marker: string;
beforeEach(() => {
	dir = fs.realpathSync(mkScratchDir("review-route-"));
	const rows = structuredClone(routing);
	Object.assign(rows.modes.burn.route.opus, BURN_ROW);
	const file = path.join(dir, "routing.json");
	fs.writeFileSync(file, JSON.stringify(rows));
	vi.stubEnv("WFC_MODEL_ROUTING", file);
	project = path.join(dir, "project");
	fs.mkdirSync(project);
	initGitRepo(project, path.join(project, ".git", "no-hooks"));
	marker = path.join(dir, "burn-mode");
	fs.writeFileSync(marker, "");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const routesFile = () =>
	path.join(project, ".claude/tmp/markers/.dispatch-routes-s1");

const route = (env: Record<string, string> = {}, args: string[] = []) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: project,
		encoding: "utf8",
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: path.join(dir, "config"),
			CLAUDE_PROJECT_DIR: project,
			CLAUDE_CODE_SESSION_ID: "s1",
			WFC_BURN_MARKER: marker,
			WFC_OVERFLOW_SESSION: "",
			...env,
		},
	});

const dispatchOutput = (call: Record<string, string>, session = "s1") => {
	const { output } = runCore(
		"guard-dispatch-gate",
		{
			tool_name: "Agent",
			session_id: session,
			tool_input: {
				subagent_type: "code-reviewer",
				description: "Standards axis",
				prompt: "Review it.\nArtefact: .claude/tmp/review-standards-s1.md",
				...call,
			},
		},
		{ root: project, env: { WFC_BURN_MARKER: marker } },
	);
	return JSON.stringify(output);
};

const isRefused = (call: Record<string, string>, session?: string) =>
	dispatchOutput(call, session).includes('"permissionDecision":"deny"');

describe("a review's route, recorded before its first sends (#8313)", () => {
	it("prints burn mode's fields, and every reviewer's first send naming them passes", () => {
		const r = route();
		expect([r.stderr, r.stdout, r.status]).toEqual(["", BURN_FIELDS, 0]);
		expect(isRefused(BURN_ROUTE)).toBe(false);
		expect(isRefused({ ...BURN_ROUTE, description: "Spec and Reach" })).toBe(
			false,
		);
		expect(
			isRefused({
				...BURN_ROUTE,
				subagent_type: "workflow-core:code-reviewer",
			}),
		).toBe(false);
	});

	it("calls a send on the recorded route no departure from the effort guide", () => {
		route();
		const out = dispatchOutput(BURN_ROUTE);
		expect(out).toContain("names its artefact");
		expect(out).not.toContain("a departure from");
	});

	it("leaves a first send refused where no route is recorded", () => {
		expect(isRefused(BURN_ROUTE)).toBe(true);
	});

	it.each([
		["the standing model", { model: "opus" }],
		["another effort", { model: "fable", effort: "high" }],
		["no effort", { model: "fable" }],
		["another agent type", { ...BURN_ROUTE, subagent_type: "general-purpose" }],
	])("still refuses %s once the route is recorded", (_n, call) => {
		route();
		expect(isRefused(call)).toBe(true);
	});

	it("records for its own session alone", () => {
		route();
		expect(isRefused(BURN_ROUTE, "s2")).toBe(true);
	});

	it("never lets a refused send's own route pass a reviewer of another description", () => {
		expect(isRefused({ ...BURN_ROUTE, description: "by hand" })).toBe(true);
		expect(isRefused({ model: "opus", effort: "low" })).toBe(true);
	});

	it("prints nothing with burn mode off, when the standing settings pass and a burn route recorded earlier does not", () => {
		route();
		fs.rmSync(marker);
		const r = route();
		expect([r.stderr, r.stdout, r.status]).toEqual(["", "", 0]);
		expect(isRefused({ model: "opus" })).toBe(false);
		expect(isRefused(BURN_ROUTE)).toBe(true);
	});

	it("prints nothing in a session on an overflow seat, which burn mode leaves alone", () => {
		const r = route({ WFC_OVERFLOW_SESSION: "s1" });
		expect([r.stderr, r.stdout, r.status]).toEqual(["", "", 0]);
	});

	it("keeps one record however often it runs", () => {
		route();
		expect(route().stdout).toBe(BURN_FIELDS);
		expect(
			fs.readFileSync(routesFile(), "utf8").trim().split("\n"),
		).toHaveLength(1);
	});

	it("records nothing and says so with no session id, and refuses an argument", () => {
		const r = route({ CLAUDE_CODE_SESSION_ID: "" });
		expect([r.stdout, r.status]).toEqual(["", 1]);
		expect(r.stderr).toContain("no route was recorded");
		const refused = route({}, ["extra"]);
		expect([refused.stdout, refused.status]).toEqual(["", 2]);
		expect(refused.stderr).toContain("unexpected argument: extra");
	});

	it("fails, saying why, where the routing file cannot be read", () => {
		const absent = path.join(dir, "absent.json");
		const r = route({ WFC_MODEL_ROUTING: absent });
		expect([r.stdout, r.status]).toEqual(["", 1]);
		expect(r.stderr).toContain(absent);
		expect(r.stderr).toContain("no route was recorded");
	});

	it("fails, naming no fields, where the route cannot be recorded", () => {
		fs.mkdirSync(path.dirname(routesFile()), { recursive: true });
		fs.symlinkSync(path.join(dir, "absent", "routes"), routesFile());
		const r = route();
		expect([r.stdout, r.status]).toEqual(["", 1]);
		expect(r.stderr).toContain("routed-target record not written");
		expect(r.stderr).toContain("no route was recorded");
	});

	it("names the fields and fails where the record cannot be read, when the gate passes them", () => {
		fs.mkdirSync(routesFile(), { recursive: true });
		const r = route();
		expect([r.stdout, r.status]).toEqual([BURN_FIELDS, 1]);
		expect(r.stderr).toContain("routed-target record unread");
		expect(isRefused(BURN_ROUTE)).toBe(false);
	});
});
