// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	AGENTS_FUNCTION,
	BASHRC,
	buildLiveBlock,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	sandbox,
	TIDES_BLOCK,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js and the ~/.bashrc launch block", () => {
	it("leaves a block already present untouched, warning where it differs with the block it would write, and never checks its own aliases as clashes", () => {
		const old = buildLiveBlock("tides", "td");
		const bashrc = `${BASHRC}\n${AGENTS_FUNCTION}\n\n${old}\n`;
		const s = sandbox({ bashrc });
		fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
		const r = s.run();
		expect(r.status, r.stdout).toBe(1);
		const start = `${BASHRC}\n${AGENTS_FUNCTION}\n\n`.split("\n").length;
		expect(r.stdout).toContain(
			`bashrc         skipped — kept as found — ${s.rc} lines ${start}-${start + 5}\n${old.replace(/^/gm, "  ")}\n  warning: the tides block in ${s.rc} differs from what this run would write, and is kept. This run would write:\n${TIDES_BLOCK.replace(/^/gm, "  ")}\n`,
		);
		expect(fs.readFileSync(s.rc, "utf8")).toBe(bashrc);
		expect(s.readBackups()).toEqual([]);
	}, 170_000);

	it("reads a block differing only by trailing whitespace as already written", () => {
		const s = sandbox({
			bashrc: `${BASHRC}\n${TIDES_BLOCK.replace(/\n/g, "  \n")}\n`,
		});
		const r = s.run("--dry-run");
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toMatch(/^bashrc {9}skipped — already done — /m);
		expect(r.stdout).not.toContain("warning:");
	});

	it(
		"adds the _wfc_agents function beside a block kept as found, where ~/.bashrc defines none (#8677)",
		() => {
			const bashrc = `${BASHRC}\n${buildLiveBlock("tides", "td")}\n`;
			const s = sandbox({ bashrc });
			fs.writeFileSync(path.join(s.sb, "fail/issue-create"), "");
			const r = s.run();
			expect(r.status, r.stdout).toBe(1);
			expect(fs.readFileSync(s.rc, "utf8")).toBe(
				`${bashrc}\n${AGENTS_FUNCTION}\n`,
			);
			const [backup = ""] = s.readBackups();
			expect(s.readBackups()).toHaveLength(1);
			const line = `${bashrc}\n`.split("\n").length;
			expect(r.stdout).toContain("bashrc         skipped — kept as found — ");
			expect(r.stdout).toContain(
				`bashrc         done — ${s.rc} lines ${line}-${line}, backed up to ${path.join(s.home, backup)}\n  ${AGENTS_FUNCTION}\n`,
			);
		},
		RUN_TIMEOUT_MS,
	);

	it("never names a launch alias that a block kept as found does not define", () => {
		const old = [
			"# --- tides, one alias per plan ---",
			"alias td1='(cd ~/tides && claude agents)'",
			"# --- end tides block ---",
		].join("\n");
		const s = sandbox({ bashrc: `${BASHRC}\n${old}\n`, hooks: false });
		const r = s.run();
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain(
			"Open a new terminal tab and start a session in ~/tides: the kept ~/.bashrc block defines no td2",
		);
		expect(r.stdout).not.toContain("and run: td2");
	}, 170_000);
});
