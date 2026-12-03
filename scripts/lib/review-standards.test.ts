// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./guard-errors-log-testkit.ts";
import {
	missingBase,
	standardsBase,
	standardsGlossary,
	standardsGlossaryLine,
	standardsShown,
	standardsState,
} from "./review-standards.js";
import { shellQuote } from "./sh-quote.mts";

const LIB = path.resolve(__dirname, "review-standards.sh");

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-standards-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const run = (root: string, body: string) =>
	spawnSync(
		"bash",
		[
			"-c",
			`${root === "" ? "sp_core_root() { :; }; " : ""}source "$LIB" && ${body}`,
		],
		{
			encoding: "utf8",
			env: {
				...process.env,
				WFC_SCRIPT_ROOT: root,
				LIB,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CONFIG_DIR: dir,
			},
		},
	);

describe("an unresolved core root (#947 review)", () => {
	it("prints no base path and fails, so the caller keeps its default", () => {
		const r = run("", "review_standards_base");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
	});

	it("reports no state, so the caller hands over both files", () => {
		const r = run("", "review_standards_state");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
	});

	it("logs the review as run with its root unresolved", () => {
		expect(run("", "review_standards_log_missing_base").status).toBe(0);
		expect(readGuardErrorsLog(dir)).toContain("standards core root unresolved");
	});
});

describe("a resolved core root", () => {
	it("names the base under that root", () => {
		const r = run(dir, "review_standards_base");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(path.join(dir, "docs", "code-standards-base.md"));
	});

	it("reports neither where neither standards file exists", () => {
		const r = run(dir, "review_standards_state");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("neither");
	});

	it("logs an absent base as absent, naming its path", () => {
		expect(run(dir, "review_standards_log_missing_base").status).toBe(0);
		const log = readGuardErrorsLog(dir);
		expect(log).toContain("standards base absent");
		expect(log).toContain(path.join(dir, "docs", "code-standards-base.md"));
	});

	it("logs nothing where the base is present", () => {
		fs.mkdirSync(path.join(dir, "docs"));
		fs.writeFileSync(
			path.join(dir, "docs", "code-standards-base.md"),
			"base\n",
		);
		expect(run(dir, "review_standards_log_missing_base").status).toBe(0);
		expect(readGuardErrorsLog(dir)).toBe("");
	});
});

describe("the host's glossary (#1373)", () => {
	it("names the host's GLOSSARY.md where it exists", () => {
		fs.writeFileSync(path.join(dir, "GLOSSARY.md"), "# Glossary\n");
		const r = run(dir, "review_standards_glossary");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(path.join(dir, "GLOSSARY.md"));
	});

	it("prints nothing and fails where the host has none", () => {
		const r = run(dir, "review_standards_glossary");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
	});

	it("words the hand-over sentence round that path, and nothing where there is none", () => {
		expect(run(dir, "review_standards_glossary_line").stdout).toBe("");
		fs.writeFileSync(path.join(dir, "GLOSSARY.md"), "# Glossary\n");
		expect(run(dir, "review_standards_glossary_line").stdout).toBe(
			" Hand the Standards axis `GLOSSARY.md` too, for base §G8.",
		);
	});
});

describe("a path as a session is handed it (#1729)", () => {
	it("names a path under the host root relative to it", () => {
		expect(
			run(
				dir,
				`review_standards_shown ${shellQuote(path.join(dir, "docs", "x.md"))}`,
			).stdout,
		).toBe("docs/x.md");
	});

	it("names a path outside the host root whole, as an adopter's plugin-cache base", () => {
		expect(
			run(dir, `review_standards_shown "/elsewhere/docs/x.md"`).stdout,
		).toBe("/elsewhere/docs/x.md");
	});
});

describe("the base as a session is handed it (#1779)", () => {
	it("names a base under the host root relative to it", () => {
		const r = run(dir, "review_standards_base_shown");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("docs/code-standards-base.md");
	});

	it("names a base outside the host root whole", () => {
		const core = fs.mkdtempSync(path.join(os.tmpdir(), "review-core-"));
		try {
			expect(run(core, "review_standards_base_shown").stdout).toBe(
				path.join(core, "docs", "code-standards-base.md"),
			);
		} finally {
			fs.rmSync(core, { recursive: true, force: true });
		}
	});

	it("prints nothing and fails where the core root is unresolved, so the caller keeps its default", () => {
		const r = run("", "review_standards_base_shown");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
	});
});

describe("the Node twin keeps step (#2792)", () => {
	let core: string;
	beforeEach(() => {
		core = fs.mkdtempSync(path.join(os.tmpdir(), "review-core-"));
	});
	afterEach(() => {
		fs.rmSync(core, { recursive: true, force: true });
	});
	const touch = (...parts: string[]) => {
		fs.mkdirSync(path.join(...parts.slice(0, -1)), { recursive: true });
		fs.writeFileSync(path.join(...parts), "x\n");
	};

	it.each([
		["both", true, true],
		["base", true, false],
		["local", false, true],
		["neither", false, false],
	])("answers %s alike", (state, base, local) => {
		if (base) touch(core, "docs", "code-standards-base.md");
		if (local) touch(dir, "docs", "code-standards.md");
		expect(standardsState(core, dir)).toBe(state);
		expect(run(core, "review_standards_state").stdout).toBe(state);
	});

	it("reads a directory where a file belongs as absent, as `[[ -f ]]` does", () => {
		fs.mkdirSync(path.join(core, "docs", "code-standards-base.md"), {
			recursive: true,
		});
		expect(standardsState(core, dir)).toBe("neither");
		expect(run(core, "review_standards_state").stdout).toBe("neither");
	});

	it("names the base alike, under the host root and outside it", () => {
		expect(standardsBase(core, dir)).toBe(
			run(core, "review_standards_base").stdout,
		);
		expect(standardsShown(standardsBase(dir, dir), dir)).toBe(
			run(dir, "review_standards_base_shown").stdout,
		);
		expect(standardsShown(standardsBase(core, dir), dir)).toBe(
			run(core, "review_standards_base_shown").stdout,
		);
	});

	it("names a path that only shares the host root's prefix whole", () => {
		const p = `${dir}x/docs/x.md`;
		expect(standardsShown(p, dir)).toBe(p);
		expect(run(dir, `review_standards_shown ${shellQuote(p)}`).stdout).toBe(p);
	});

	it("words the glossary alike, and nothing where there is none", () => {
		expect(standardsGlossary(dir)).toBeNull();
		expect(standardsGlossaryLine(dir)).toBe(
			run(dir, "review_standards_glossary_line").stdout,
		);
		touch(dir, "GLOSSARY.md");
		expect(standardsGlossary(dir)).toBe(
			run(dir, "review_standards_glossary").stdout,
		);
		expect(standardsGlossaryLine(dir)).toBe(
			" Hand the Standards axis `GLOSSARY.md` too, for base §G8.",
		);
		expect(standardsGlossaryLine(dir)).toBe(
			run(dir, "review_standards_glossary_line").stdout,
		);
	});

	it("records an absent base as the bash twin logs it, and nothing where present", () => {
		expect(run(core, "review_standards_log_missing_base").status).toBe(0);
		const r = missingBase(core, dir);
		expect(r).toEqual({
			what: "standards base absent — Standards axis reviewed without it",
			detail: path.join(core, "docs", "code-standards-base.md"),
		});
		expect(readGuardErrorsLog(dir)).toContain(`${r?.what}`);
		touch(core, "docs", "code-standards-base.md");
		expect(missingBase(core, dir)).toBeNull();
	});

	it("names the core's base where the host only keeps a copy of its own", () => {
		touch(core, "docs", "code-standards-base.md");
		touch(dir, "docs", "code-standards-base.md");
		const coreBase = path.join(core, "docs", "code-standards-base.md");
		expect(standardsBase(core, dir)).toBe(coreBase);
		expect(run(core, "review_standards_base").stdout).toBe(coreBase);
	});

	it("names workflow-core's own base over the pinned core's, so a review outlives the pin (#6330), beside the core's where the host only keeps a copy", () => {
		touch(core, "docs", "code-standards-base.md");
		touch(dir, "docs", "code-standards-base.md");
		touch(dir, "self-plugin", "hooks", "hooks.json");
		expect(standardsShown(standardsBase(core, dir), dir)).toBe(
			"docs/code-standards-base.md",
		);
		expect(run(core, "review_standards_base_shown").stdout).toBe(
			"docs/code-standards-base.md",
		);
		fs.rmSync(core, { recursive: true, force: true });
		expect(standardsState(core, dir)).toBe("base");
		expect(run(core, "review_standards_state").stdout).toBe("base");
		expect(missingBase(core, dir)).toBeNull();
	});
});
