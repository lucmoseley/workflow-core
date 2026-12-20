// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	LINK_READ_FAKE,
	LINK_READS,
	LINKS_GRAPHQL_FAKE,
} from "./lib/gh-fake.ts";
import { GH_LOGGED_OUT_HANDLER, installGhStubServer } from "./lib/gh-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "archive-closed-children.js");

let dir: string;

interface Kid {
	number: number;
	id: number;
	title?: string;
	state?: "open" | "closed";
	parent: number | null;
	subIssuesTotal?: number;
}

interface Fixture {
	map: number;
	kids: Kid[];
	unreachable?: boolean;
	sevenLayers?: number[];
	moveFails?: Record<number, string>;
	createFails?: boolean;
	linkFails?: boolean;
	closeFails?: boolean;
	full?: number[];
}

const STATE = () => path.join(dir, "state.json");
const CALLS = () => path.join(dir, "calls.log");

const HANDLER = `${LINK_READ_FAKE}
${LINKS_GRAPHQL_FAKE}
const fs = require("node:fs");
const statePath = env.ARCHIVE_STATE;
const callsPath = env.ARCHIVE_CALLS;
fs.appendFileSync(callsPath, argv.join(" ") + "\\n");
const state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
const save = (s) => fs.writeFileSync(statePath, JSON.stringify(s));
const die = (msg) => { err("gh: " + msg + "\\n"); exit(1); };

const s0 = state();
if (s0.fx.unreachable) { ${GH_LOGGED_OUT_HANDLER} }

const p = argv.find((a) => a.startsWith("repos/")) || "";
const jq = argv.includes("--jq") ? argv[argv.indexOf("--jq") + 1] : null;
if (argv[1] === "graphql") serveHandlerAnswer(answerLinks(argv, () => ({})));
if (jq === ".full_name") { out("o/r\\n"); exit(0); }
const fValues = argv.filter((a, i) => argv[i - 1] === "-F");
const fVal = (name) => {
  const hit = fValues.find((a) => a.startsWith(name + "="));
  return hit ? hit.slice(name.length + 1) : undefined;
};

if (argv[0] === "issue" && argv[1] === "create") {
  if (s0.fx.createFails) die("HTTP 500 (issue create)");
  const s = state();
  const number = s.nextNumber++;
  const id = s.nextId++;
  const title = argv[argv.indexOf("--title") + 1];
  s.kids.push({ number, id, title, state: "open", parent: null });
  save(s);
  out("https://github.com/o/r/issues/" + number + "\\n");
  exit(0);
}

if (argv[0] === "issue" && argv[1] === "close") {
  if (s0.fx.closeFails) die("HTTP 500 (issue close)");
  const n = Number(argv[2]);
  const s = state();
  const k = s.kids.find((x) => x.number === n);
  if (k) k.state = "closed";
  save(s);
  exit(0);
}

if (argv[0] === "issue" && argv[1] === "list") {
  const s = state();
  const searchArg = argv[argv.indexOf("--search") + 1] || "";
  const m = /in:title "(.*)"/.exec(searchArg);
  const wanted = m ? m[1] : null;
  const rows = s.kids
    .filter((k) => wanted === null || k.title === wanted)
    .map((k) => ({ number: k.number, title: k.title, state: k.state?.toUpperCase() }));
  out(JSON.stringify(rows) + "\\n");
  exit(0);
}

const postMatch = /issues\\/(\\d+)\\/sub_issues$/.exec(p);
if (argv.includes("--method") && argv.includes("POST") && postMatch) {
  const target = Number(postMatch[1]);
  const childId = Number(fVal("sub_issue_id"));
  const replaceParent = fVal("replace_parent") === "true";
  const s = state();
  const child = s.kids.find((k) => k.id === childId);
  if (!child) die("HTTP 404 (no such sub_issue_id)");
  if (s0.fx.sevenLayers && s0.fx.sevenLayers.includes(child.number))
    die("You can't add more than 7 layers of sub-issues (HTTP 422)");
  if (s0.fx.moveFails && s0.fx.moveFails[child.number])
    die(s0.fx.moveFails[child.number]);
  if (s0.fx.full && s0.fx.full.includes(target))
    die("Parent cannot have more than 100 sub-issues (HTTP 422)");
  if (!replaceParent && s0.fx.linkFails) die("HTTP 422 (link under map)");
  child.parent = target;
  save(s);
  exit(0);
}

const getMatch = /^repos\\/(.+)\\/issues\\/(\\d+)\\/sub_issues$/.exec(p);
if (getMatch && !argv.includes("--method")) {
  const n = Number(getMatch[2]);
  const s = state();
  const rows = s.kids.filter((k) => k.parent === n);
  if (jq === ${JSON.stringify(LINK_READS.children.jq)}) {
    out(buildChildRows(getMatch[1], ...rows.map((k) => k.number)).stdout);
    exit(0);
  }
  out(JSON.stringify([rows.map(({ parent, subIssuesTotal, ...r }) => ({
    ...r,
    ...(subIssuesTotal ? { sub_issues_summary: { total: subIssuesTotal } } : {}),
  }))]) + "\\n");
  exit(0);
}

const oneMatch = /issues\\/(\\d+)$/.exec(p);
if (oneMatch && argv.includes("--jq")) {
  const n = Number(oneMatch[1]);
  const s = state();
  const k = s.kids.find((x) => x.number === n);
  out((jq === ".state" ? (k ? k.state : "open") : String(k ? k.id : 0)) + "\\n");
  exit(0);
}

die("unexpected call: " + argv.join(" "));
`;

const serveGh = installGhStubServer(HANDLER);

const stubGh = (fx: Fixture) => {
	const statePath = STATE();
	fs.writeFileSync(
		statePath,
		JSON.stringify({
			fx,
			kids: fx.kids,
			nextNumber: 9000,
			nextId: 90_000,
		}),
	);
	fs.writeFileSync(CALLS(), "");
	const stub = serveGh(dir);
	return {
		...stub,
		env: {
			...stub.env,
			ARCHIVE_STATE: statePath,
			ARCHIVE_CALLS: CALLS(),
			WFC_LINK_SLEEP: "0",
		},
	};
};

const spawn = (stub: ReturnType<typeof stubGh>, args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, ...stub.env, GITHUB_ACTIONS: "" },
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};

const readCalls = () =>
	fs.existsSync(CALLS())
		? fs.readFileSync(CALLS(), "utf8").trim().split("\n").filter(Boolean)
		: [];

const readState = () => JSON.parse(fs.readFileSync(STATE(), "utf8"));

const run = (fx: Fixture, args: string[] = []) => {
	const stub = stubGh(fx);
	return spawn(stub, [String(fx.map), ...args]);
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-children-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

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

describe("reusing an existing container", () => {
	it("moves only the newly closed direct children, creating nothing", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "closed",
					parent: 8,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(false);

		const s = readState();
		const child = s.kids.find((k: Kid) => k.number === 11);
		expect(child.parent).toBe(50);
	});

	it("running it twice creates no second empty container", () => {
		const fx: Fixture = {
			map: 8,
			kids: [{ number: 10, id: 2, state: "closed", parent: 8 }],
		};
		const stub = stubGh(fx);
		const first = spawn(stub, [String(fx.map)]);
		expect(first.status).toBe(0);

		fs.writeFileSync(CALLS(), "");
		const second = spawn(stub, [String(fx.map)]);
		expect(second.status).toBe(0);
		expect(second.out).toContain("nothing to archive");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);

		const s = readState();
		const containers = s.kids.filter((k: Kid) => k.number >= 9000);
		expect(containers.length).toBe(1);
	});

	it("finds an orphaned container by search and links + closes it (#92)", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "open",
					parent: null,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("reusing it");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number === 50);
		expect(container.parent).toBe(8);
		expect(container.state).toBe("closed");
	});

	it("closes a container found already linked but not yet closed", () => {
		const r = run({
			map: 8,
			kids: [
				{
					number: 50,
					id: 5,
					title: "Archive: closed children of #8",
					state: "open",
					parent: 8,
				},
				{ number: 11, id: 3, state: "closed", parent: 8 },
			],
		});
		expect(r.status).toBe(0);
		expect(readCalls().some((c) => c.startsWith("issue close"))).toBe(true);

		const s = readState();
		const container = s.kids.find((k: Kid) => k.number === 50);
		expect(container.state).toBe("closed");
	});
});

describe("a full container (#8327)", () => {
	const buildFull = (state: "open" | "closed" = "closed"): Kid => ({
		number: 50,
		id: 5,
		title: "Archive: closed children of #8",
		state,
		parent: 8,
		subIssuesTotal: 100,
	});
	const closedKids: Kid[] = [
		{ number: 11, id: 3, state: "closed", parent: 8 },
		{ number: 12, id: 4, state: "closed", parent: 8 },
	];
	const nextContainer = () =>
		readState().kids.find(
			(k: Kid) => k.title === "Archive 2: closed children of #8",
		);
	const parentOf = (n: number) =>
		readState().kids.find((k: Kid) => k.number === n).parent;

	it("rolls into a new numbered container, linked and closed, never trying the full one", () => {
		const r = run({ map: 8, kids: [buildFull(), ...closedKids] });
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("FAIL");
		const next = nextContainer();
		expect(next).toMatchObject({ parent: 8, state: "closed" });
		expect([parentOf(11), parentOf(12)]).toEqual([next.number, next.number]);
		expect(
			readCalls().filter(
				(c) => c.includes("issues/50/sub_issues") && c.includes("--method"),
			),
		).toEqual([]);
	});

	it("rolls on when GitHub refuses a move at the cap the count did not show", () => {
		const r = run({
			map: 8,
			kids: [{ ...buildFull(), subIssuesTotal: 99 }, ...closedKids],
			full: [50],
		});
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("FAIL");
		expect(r.out).toContain(
			"#50 is at GitHub's 100-sub-issue cap — rolling the rest into the next container",
		);
		const next = nextContainer();
		expect(r.out).toContain(`into #50, #${next.number}`);
		expect(next).toMatchObject({ parent: 8, state: "closed" });
		expect([parentOf(11), parentOf(12)]).toEqual([next.number, next.number]);
	});

	it("reuses a numbered container found by title rather than opening another", () => {
		const r = run({
			map: 8,
			kids: [
				buildFull(),
				{
					number: 60,
					id: 6,
					title: "Archive 2: closed children of #8",
					state: "open",
					parent: null,
				},
				...closedKids,
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("reusing it");
		expect(r.out).toContain("moved 2 closed child(ren) of #8 into #60.");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(nextContainer()).toMatchObject({ parent: 8, state: "closed" });
		expect(parentOf(11)).toBe(60);
	});

	it("still closes a full container left open", () => {
		const r = run({ map: 8, kids: [buildFull("open")] });
		expect(r.status).toBe(0);
		expect(r.out).toContain("moved 0 closed child(ren) of #8 into #50.");
		expect(readState().kids.find((k: Kid) => k.number === 50).state).toBe(
			"closed",
		);
	});

	it("FAILs with ARCHIVE-MOVE-FAILED, opening no third, when even a new container refuses at the cap", () => {
		const r = run({ map: 8, kids: [buildFull(), ...closedKids], full: [9000] });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"ARCHIVE-MOVE-FAILED  #11 could not be moved into #9000: GitHub refused even a new container at the 100-sub-issue cap",
		);
		expect(r.out).toContain("#12 could not be moved into #9000");
		expect(
			readCalls().filter((c) => c.startsWith("issue create")),
		).toHaveLength(1);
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
