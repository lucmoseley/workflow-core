// @vitest-environment node

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readCoreRoute } from "./core-route.mts";
import { fileIssueKit, LABELS } from "./file-issue-testkit.ts";
import { hostFindingsStore } from "./findings-log-store.mts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { loadRegister } from "./rulings.mts";

const kit = fileIssueKit();
const { sb, at, setUp, serve, readCreates } = kit;
const emptyRepo = defineTemplate(emptyRepoTemplate);

const VERDICT = "scripts/lib/ci-verdict.js";
const DOC = ".claude/workflow-core.glossary.md";

const write = (dir: string, rel: string, text = "") => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};

const config = (dir: string, tracker: string, name: string) =>
	write(
		dir,
		".claude/workflow-core.json",
		JSON.stringify({ contract: 1, founder: "T", tracker, name }),
	);

function buildCore(dir: string) {
	write(dir, ".claude-plugin/plugin.json", '{"name":"workflow-core"}');
	write(dir, VERDICT);
	write(dir, "scripts/browse.py");
	write(dir, "scripts/gate.js");
	write(dir, DOC);
}

const track = (...files: string[]) => {
	for (const f of files) write(sb.repo, f);
	execFileSync("git", ["add", "--", ...files], { cwd: sb.repo });
};

const installed = () => at("installed");
const home = () => at("machine");
const checkout = () => path.join(home(), "workflow-core");

beforeEach(() => {
	emptyRepo.instantiate(sb.repo);
	vi.stubEnv("CLAUDE_CONFIG_DIR", sb.home);
	vi.stubEnv("CLAUDE_PROJECT_DIR", sb.repo);
	setUp();
	serve(
		"repos/acme/core/labels",
		LABELS.map((name) => ({ name })),
	);
	buildCore(installed());
	buildCore(checkout());
	config(checkout(), "acme/core", "workflow-core");
	fs.mkdirSync(path.join(checkout(), ".git"), { recursive: true });
});

type Ports = NonNullable<Parameters<typeof kit.core>[1]>["ports"];

const log = (
	file: string,
	{ adopter = "design-vault", ports = {} as Ports } = {},
) => {
	const isCore = adopter === "workflow-core";
	const tracker = isCore ? "acme/core" : "acme/widgets";
	config(sb.repo, tracker, adopter);
	const manifest = path.join(sb.repo, ".claude-plugin");
	if (isCore)
		write(sb.repo, ".claude-plugin/plugin.json", '{"name":"workflow-core"}');
	else fs.rmSync(manifest, { recursive: true, force: true });
	return kit.core(
		[
			"--title",
			"a named rerun reads as a red main",
			"--label",
			"takes:implement",
			"--standalone",
			"met in passing",
			"--body-file",
			"-",
			"--origin",
			"found-in-passing",
			"--no-fault",
			"--fingerprint-file",
			file,
			"--fingerprint-check",
			"rerun",
			"--fingerprint-kind",
			"defect",
		],
		{
			sessionId: randomUUID(),
			ports: {
				...(isCore ? { tracked: () => new Set([file]) } : {}),
				findings: (repo, root) =>
					hostFindingsStore(repo, isCore ? checkout() : root),
				coreRoute: (given, from) =>
					readCoreRoute(given, {
						...from,
						here: sb.repo,
						core: installed(),
						home: home(),
					}),
				...ports,
			},
		},
	);
};

const logged = (repo: string, root: string) =>
	hostFindingsStore(repo, root)
		.read(Date.parse("2026-11-13T09:00:00.000Z"))
		.flatMap((e) =>
			e.type === "sighting" ? [{ print: e.fingerprint, body: e.body }] : [],
		);

const inCore = () => logged("acme/core", checkout());
const inAdopter = () => logged("acme/widgets", sb.repo);

describe("a finding on a core file, from an adopter (#8706)", () => {
	it("appends to the core's log with the felt-in line, and not the adopter's", () => {
		const r = log(VERDICT);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`${VERDICT} is workflow-core's: logged in acme/core's findings log, not acme/widgets's.`,
		);
		expect(inCore()).toEqual([
			{
				print: `${VERDICT} rerun defect`,
				body: `Ticket body.\n\n**Felt in:** ${path.basename(sb.repo)}\n`,
			},
		]);
		expect(inAdopter()).toEqual([]);
	});

	it("takes the installed core's absolute path as the core file", () => {
		log(path.join(installed(), VERDICT));
		expect(inCore().map((s) => s.print)).toEqual([`${VERDICT} rerun defect`]);
	});

	it("counts two adopters and the core together, and promotes one ticket on the third", () => {
		log(VERDICT);
		log(VERDICT, { adopter: "mantahostels" });
		const r = log(VERDICT, { adopter: "workflow-core" });
		expect(r.stdout).toContain("on sighting 3.");
		expect(readCreates()).toHaveLength(1);
		expect(readCreates()[0]).toContain("--repo acme/core");
	});

	it("checks a routed promotion against the core's rulings register", () => {
		const readRulings = vi.fn((root?: string) => loadRegister(root ?? sb.repo));
		for (const adopter of ["design-vault", "mantahostels", "watch-digest"])
			log(VERDICT, { adopter, ports: { readRulings } });
		expect(readCreates()).toHaveLength(1);
		expect(new Set(readRulings.mock.calls.map(([root]) => root))).toEqual(
			new Set([checkout()]),
		);
	});

	it("routes an upgrade-written copy to the core, and keeps the adopter's own colliding file", () => {
		track("scripts/browse.py", "scripts/gate.js", DOC);
		log(DOC);
		log("scripts/browse.py");
		log("scripts/gate.js");
		expect(inCore().map((s) => s.print)).toEqual([
			`${DOC} rerun defect`,
			"scripts/browse.py rerun defect",
		]);
		expect(inAdopter().map((s) => s.print)).toEqual([
			"scripts/gate.js rerun defect",
		]);
	});

	it("still refuses a path neither has", () => {
		const r = log("scripts/nowhere.js");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("is not a file this checkout tracks");
	});

	it("logs nothing and names the cause where the machine has no core checkout", () => {
		fs.rmSync(checkout(), { recursive: true });
		const r = log(VERDICT);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("no workflow-core checkout");
		expect([...inCore(), ...inAdopter()]).toEqual([]);
	});
});
