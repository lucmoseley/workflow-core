import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { LINK_READ_FAKE, LINK_READS, LINKS_GRAPHQL_FAKE } from "./gh-fake.ts";
import { GH_LOGGED_OUT_HANDLER, installGhStubServer } from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "../archive-closed-children.js");

let dir: string;

export interface Kid {
	number: number;
	id: number;
	title?: string;
	state?: "open" | "closed";
	parent: number | null;
	subIssuesTotal?: number;
}

export interface Fixture {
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

export const statePath = () => path.join(dir, "state.json");

export const callsPath = () => path.join(dir, "calls.log");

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

export const stubGh = (fx: Fixture) => {
	const stateFile = statePath();
	fs.writeFileSync(
		stateFile,
		JSON.stringify({
			fx,
			kids: fx.kids,
			nextNumber: 9000,
			nextId: 90_000,
		}),
	);
	fs.writeFileSync(callsPath(), "");
	const stub = serveGh(dir);
	return {
		...stub,
		env: {
			...stub.env,
			ARCHIVE_STATE: stateFile,
			ARCHIVE_CALLS: callsPath(),
			WFC_LINK_SLEEP: "0",
		},
	};
};

export const spawn = (stub: ReturnType<typeof stubGh>, args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, ...stub.env, GITHUB_ACTIONS: "" },
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};

export const readCalls = () =>
	fs.existsSync(callsPath())
		? fs.readFileSync(callsPath(), "utf8").trim().split("\n").filter(Boolean)
		: [];

export const readState = () => JSON.parse(fs.readFileSync(statePath(), "utf8"));

export const run = (fx: Fixture, args: string[] = []) => {
	const stub = stubGh(fx);
	return spawn(stub, [String(fx.map), ...args]);
};

export function setUpArchiveDir(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-children-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
