// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	CALLS,
	type Fixture,
	type Kid,
	readCalls,
	readState,
	run,
	STATE,
	setUpArchiveDir,
	spawn,
	stubGh,
} from "./lib/archive-closed-children-testkit.ts";

setUpArchiveDir();

describe("nothing to archive", () => {
	it("does nothing when the map has no sub-issues at all", () => {
		const r = run({ map: 8, kids: [] });
		expect(r.status).toBe(0);
		expect(r.out).toContain("nothing to archive");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});

	it("does nothing when every direct child is open", () => {
		const r = run({
			map: 8,
			kids: [{ number: 9, id: 1, state: "open", parent: 8 }],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("nothing to archive");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});
});

describe("creating the container", () => {
	it("creates, moves, links last, and closes, in one run", () => {
		const r = run({
			map: 8,
			kids: [
				{ number: 9, id: 1, state: "open", parent: 8 },
				{ number: 10, id: 2, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("moved 1 closed child(ren)");

		const c = readCalls();
		const createIdx = c.findIndex((l) => l.startsWith("issue create"));
		const moveIdx = c.findIndex(
			(l) => l.includes("/sub_issues") && l.includes("replace_parent=true"),
		);
		const linkIdx = c.findIndex(
			(l) =>
				l.includes("/sub_issues") &&
				l.includes("sub_issue_id=") &&
				!l.includes("replace_parent"),
		);
		const closeIdx = c.findIndex((l) => l.startsWith("issue close"));
		expect(createIdx).toBeGreaterThanOrEqual(0);
		expect(moveIdx).toBeGreaterThan(createIdx);
		expect(linkIdx).toBeGreaterThan(moveIdx);
		expect(closeIdx).toBeGreaterThan(linkIdx);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number >= 9000);
		expect(container.parent).toBe(8);
		expect(container.state).toBe("closed");
		const child = s.kids.find((k: Kid) => k.number === 10);
		expect(child.parent).toBe(container.number);
	});

	it("writes nothing under --dry-run", () => {
		const r = run(
			{
				map: 8,
				kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
			},
			["--dry-run"],
		);
		expect(r.out).toContain("would move");
		expect(r.out).toContain("--dry-run wrote nothing");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(false);
		expect(readCalls().every((c) => !c.includes("--method"))).toBe(true);
	});

	it("is BROKEN, never a duplicate container, when create fails, saying none was created and closing nothing", () => {
		const r = run({
			map: 8,
			kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
			createFails: true,
		});
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
		expect(r.out).toContain("no container was created");
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(false);
	});

	it("FAILs on link failure as ARCHIVE-LINK-FAILED and never closes an unlinked container, which a re-run heals (#92)", () => {
		const fx: Fixture = {
			map: 8,
			kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
			linkFails: true,
		};
		const stub = stubGh(fx);
		const r = spawn(stub, [String(fx.map)]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("ARCHIVE-LINK-FAILED");
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(false);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number >= 9000);
		expect(container.state).toBe("open");
		const child = s.kids.find((k: Kid) => k.number === 10);
		expect(child.parent).toBe(container.number);

		fs.writeFileSync(CALLS(), "");
		fs.writeFileSync(
			STATE(),
			JSON.stringify({
				...JSON.parse(fs.readFileSync(STATE(), "utf8")),
				fx: { ...fx, linkFails: false },
			}),
		);
		const second = spawn(stub, [String(fx.map)]);
		expect(second.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(true);

		const s2 = readState();
		const containers = s2.kids.filter((k: Kid) => k.number >= 9000);
		expect(containers.length).toBe(1);
		expect(containers[0].parent).toBe(8);
		expect(containers[0].state).toBe("closed");
	});

	it("FAILs with ARCHIVE-CLOSE-FAILED on close failure but leaves the container linked, which a re-run closes (#92)", () => {
		const fx: Fixture = {
			map: 8,
			kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
			closeFails: true,
		};
		const stub = stubGh(fx);
		const r = spawn(stub, [String(fx.map)]);
		expect(r.status).toBe(1);
		expect(r.out).toContain("ARCHIVE-CLOSE-FAILED");

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number >= 9000);
		expect(container.parent).toBe(8);
		expect(container.state).toBe("open");

		fs.writeFileSync(CALLS(), "");
		fs.writeFileSync(
			STATE(),
			JSON.stringify({
				...JSON.parse(fs.readFileSync(STATE(), "utf8")),
				fx: { ...fx, closeFails: false },
			}),
		);
		const second = spawn(stub, [String(fx.map)]);
		expect(second.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);

		const s2 = readState();
		const container2 = s2.kids.find((k: Kid) => k.number >= 9000);
		expect(container2.state).toBe("closed");
	});
});

describe("container-like closed children", () => {
	it("never nests a closed child that already holds sub-issues of its own (#92)", () => {
		const r = run({
			map: 8,
			kids: [
				{ number: 20, id: 7, state: "closed", parent: 8, subIssuesTotal: 89 },
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("already holding sub-issues");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(true);

		const s = readState();
		const preexisting = s.kids.find((k: Kid) => k.number === 20);
		expect(preexisting.parent).toBe(8);
	});

	it("reports nothing to archive when only container-like children are closed", () => {
		const r = run({
			map: 8,
			kids: [
				{ number: 20, id: 7, state: "closed", parent: 8, subIssuesTotal: 89 },
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("nothing to archive");
		expect(r.out).toContain("already holding sub-issues");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});
});

describe("the 7-layer cap", () => {
	it("leaves a maximally deep child as a direct child, reported, not fatal", () => {
		const r = run({
			map: 8,
			kids: [{ number: 12, id: 4, state: "closed", parent: 8 }],
			sevenLayers: [12],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("7 layers deep");
		expect(r.out).not.toContain("FAIL");

		const s = readState();
		const child = s.kids.find((k: Kid) => k.number === 12);
		expect(child.parent).toBe(8);
	});
});

describe("failure handling", () => {
	it("FAILs with ARCHIVE-MOVE-FAILED when a move is refused for an ordinary reason, naming the issue", () => {
		const r = run({
			map: 8,
			kids: [{ number: 13, id: 6, state: "closed", parent: 8 }],
			moveFails: { 13: "HTTP 500 (transient)" },
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain("ARCHIVE-MOVE-FAILED");
		expect(r.out).toContain("#13");
	});

	it("is BROKEN, moving nothing, when a sub-issue row has no state (#6132), against creates, moves, links last, and closes, in one run", () => {
		const r = run({
			map: 8,
			kids: [
				{ number: 13, id: 6, state: "closed", parent: 8 },
				{ number: 14, id: 7, parent: 8 },
			],
		});
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"#8's sub-issues: row 1: field state is not a string",
		);
		expect(readCalls().some((c) => c.includes("--method POST"))).toBe(false);
	});

	it("is BROKEN, creating nothing, when the container search answers a row with no state (#6093), against finds an orphaned container by search and links + closes it (#92)", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					parent: null,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			'the issues titled "Archive: closed children of #8": row 0: field state is not a string',
		);
		expect(r.out).toContain("No child was archived");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
	});

	it("SKIPs at exit 0 when GitHub is unreachable", () => {
		const r = run({ map: 8, kids: [], unreachable: true });
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
	});

	it("is BROKEN (exit 2) with no map argument", () => {
		const stub = stubGh({ map: 8, kids: [] });
		const r = spawn(stub, []);
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
	});
});
