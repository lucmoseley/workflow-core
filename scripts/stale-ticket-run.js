#!/usr/bin/env node
// #5857

const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { listedSessionIds } = require("./lib/agent-liveness.js");
const {
	listIssueClaims,
	releaseIssue,
} = require("./lib/arbiter-issue-claims.js");
const { caught, orFallback } = require("./lib/caught.js");
const { CHILD_MAX_BUFFER } = require("./lib/child-buffer.mts");
const { now: clockNow } = require("./lib/clock.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { readHistory } = require("./lib/gate-projection.js");
const { recordJudged, runCheckGates } = require("./lib/gate-sweep.js");
const { gh, ghApiSlurp, ghJson, parseErrLine } = require("./lib/gh.js");
const { hostRoot } = require("./lib/host-root.js");
const {
	asObject,
	labelNames,
	objectsOrThrow,
	stringMembers,
} = require("./lib/json-shape.mts");
const { gateRefsOf } = require("./lib/issue-gate.js");
const { refKey } = require("./lib/issue-ref.mts");
const { readLinksMany } = require("./lib/link-batch.js");
const { ORIGIN_LABELS, originLabel } = require("./lib/issue-origin.js");
const { readParkMarkers } = require("./lib/parked.js");
const { findPin, isCoreHost } = require("./lib/plugin-state.js");
const { dataOrNull, readJson } = require("./lib/file-read.js");
const { readShortlist } = require("./lib/refill-frontier.js");
const { readControlChecked, loopFiles } = require("./lib/refill-files.js");
const { scopeRoots } = require("./lib/refill-loop.js");
const {
	buildCheckoutEnv,
	readAdopterCheckouts,
	readExclusionWhy,
} = require("./lib/refill-repos.js");
const { homeDir } = require("./lib/home-path.js");
const { labelPin } = require("./lib/release-lag.js");
const { scriptPath } = require("./lib/script-path.js");
const plan = require("./lib/stale-run-plan.js");
const record = require("./lib/stale-run-record.js");
const { DAY_MS } = record;
const { fileOrRefresh, refresh } = require("./lib/tracking-issue.js");
const { WATCH_CLOSED_LABEL } = require("./lib/watch-label.js");
const { loops } = require("./lib/wait-graph.js");
const { readConfig, resolveKey } = require("./lib/workflow-core-config.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("stale-ticket-run.js")} [--dry-run]`;
const PLUGIN = "workflow-core";
const BUMP_TITLE = "Bump workflow-core to ";
// guess, #5857
const CHECK_TIMEOUT_MS = 10 * 60 * 1000;
const FINDING_CHECKS = [
	"check-issue-labels.js",
	"check-open-maps.js",
	"check-issue-orphans.js",
];

/** @typedef {import("./lib/stale-run-plan.js").SnapRepo} SnapRepo */
/** @typedef {import("./lib/stale-run-plan.js").SnapIssue} SnapIssue */
/** @typedef {import("./lib/stale-run-plan.js").Act} Act */

/**
 * @param {string} script
 */
const childScript = (script) =>
	path.join(process.env.WFC_STALE_RUN_CHILDREN || __dirname, script);

/** @param {string} line */
const say = (line) => writeFd(1, `${line}\n`);
/** @param {string} line */
const warn = (line) => writeFd(2, `${line}\n`);

/**
 * @param {string} script
 * @param {string[]} args
 * @param {string} root
 * @returns {Record<string, unknown>|null}
 */
function runJson(script, args, root) {
	const r = spawnSync(process.execPath, [childScript(script), ...args], {
		cwd: root,
		env: buildCheckoutEnv(root),
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
		timeout: CHECK_TIMEOUT_MS,
	});
	const out = orFallback(() => asObject(JSON.parse(r.stdout)), null);
	if (out === null)
		warn(
			`${script} in ${root}: no --json envelope (exit ${r.status ?? r.signal})`,
		);
	return out;
}

/**
 * @template T
 * @param {string} what
 * @param {unknown[]} raw
 * @param {(row: unknown) => T[]} narrow
 * @returns {T[]}
 */
function narrowRows(what, raw, narrow) {
	const rows = raw.flatMap(narrow);
	if (rows.length < raw.length)
		warn(`${what}: ${raw.length - rows.length} malformed row(s) dropped`);
	return rows;
}

/** @param {string} script @param {Record<string, unknown>|null} envelope @returns {{tag: string, number: number}[]} */
const findingsOf = (script, envelope) =>
	narrowRows(
		`${script} findings`,
		Array.isArray(envelope?.findings) ? envelope.findings : [],
		(raw) => {
			const f = asObject(raw);
			return typeof f?.tag === "string" && typeof f.number === "number"
				? [{ tag: f.tag, number: f.number }]
				: [];
		},
	);

/** @param {string} root @returns {{tracker: string|null, fault: string|null}} */
function readTracker(root) {
	try {
		const fault = readConfig({ root, quiet: true }).faults[0];
		if (fault) return { tracker: null, fault: fault.text };
		const tracker = resolveKey("tracker", { root });
		return typeof tracker === "string" && tracker
			? { tracker, fault: null }
			: { tracker: null, fault: "no tracker resolves" };
	} catch (e) {
		return { tracker: null, fault: caught(e).message };
	}
}

/** @param {string|null|undefined} url @returns {{repo: string, number: number}|null} */
function parentOf(url) {
	const m = /repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(url ?? "");
	return m ? { repo: String(m[1]), number: Number(m[2]) } : null;
}

/**
 * @param {import("./lib/json-shape.mts").RowOf<{number: "number"}>} raw
 * @returns {SnapIssue}
 */
function issueOf(raw) {
	const { number, title, body, created_at, updated_at, parent_issue_url } = raw;
	return {
		number,
		title: typeof title === "string" ? title : "",
		labels: labelNames(raw.labels),
		body: typeof body === "string" ? body : "",
		createdAt: typeof created_at === "string" ? created_at : "",
		updatedAt: typeof updated_at === "string" ? updated_at : undefined,
		assignees:
			raw.assignees === undefined
				? []
				: stringMembers(
						objectsOrThrow(raw.assignees, `#${number}'s assignees`).map(
							(a) => a.login,
						),
					),
		parent: parentOf(
			typeof parent_issue_url === "string" ? parent_issue_url : null,
		),
		blockedBy: [],
		subIssues: [],
		timeline: [],
	};
}

/** @param {string[]} api @param {string} root @returns {SnapIssue[]} */
const readIssues = (api, root) => {
	const what = api.join(" ");
	return objectsOrThrow(ghApiSlurp(api, { cwd: root }), what, {
		number: "number",
	})
		.filter((i) => !i.pull_request)
		.map(issueOf);
};

/**
 * @param {Record<string, unknown>} e
 * @returns {import("./lib/stale-run-plan.js").TimelineRow}
 */
function parseTimelineRow(e) {
	const { event, created_at, body } = e;
	const label = asObject(e.label)?.name;
	return {
		event: typeof event === "string" ? event : "",
		created_at: typeof created_at === "string" ? created_at : "",
		body: typeof body === "string" ? body : undefined,
		label: typeof label === "string" ? { name: label } : undefined,
	};
}

/**
 * @param {string} tracker
 * @param {SnapIssue[]} issues
 * @returns {Promise<Map<number, Pick<SnapIssue, "blockedBy" | "subIssues">>>}
 */
async function readEdges(tracker, issues) {
	const reads = await readLinksMany(tracker, issues, {
		want: ["blockedBy", "subIssues"],
	});
	/** @param {import("./lib/link-batch.js").LinkRow} l */
	const edge = (l) => ({
		repo: l.repo,
		number: l.number,
		state: String(l.state).toLowerCase(),
	});
	return new Map(
		reads.flatMap(({ item, read }) =>
			read.ok
				? [
						[
							item.number,
							{
								blockedBy: (read.links.blockedBy ?? []).map(edge),
								subIssues: (read.links.subIssues ?? []).map(edge),
							},
						],
					]
				: [],
		),
	);
}

/**
 * @param {string} tracker
 * @param {SnapIssue[]} issues
 * @param {number} now
 * @returns {Map<number, NonNullable<SnapIssue["timeline"]>>}
 */
function readTimelines(tracker, issues, now) {
	/** @type {Map<number, NonNullable<SnapIssue["timeline"]>>} */
	const read = new Map();
	for (const iss of issues) {
		if (now - Date.parse(iss.createdAt) <= plan.FLOOR_DAYS * DAY_MS) continue;
		try {
			const rows = objectsOrThrow(
				ghApiSlurp([
					`repos/${tracker}/issues/${iss.number}/timeline?per_page=100`,
				]),
				`#${iss.number}'s timeline`,
			);
			read.set(iss.number, rows.map(parseTimelineRow));
		} catch (e) {
			const error = parseErrLine(e);
			warn(`${tracker}#${iss.number}: timeline unread (${error})`);
			read.set(iss.number, { error });
		}
	}
	return read;
}

/** @param {string} tracker @param {SnapIssue[]} issues @returns {string[]} */
function readClosedRefs(tracker, issues) {
	const open = new Set(
		issues.map((i) => refKey({ repo: tracker, number: i.number })),
	);
	const refs = new Map(
		issues
			.flatMap((i) => [
				...gateRefsOf(i.body, tracker),
				...(i.parent ? [i.parent] : []),
			])
			.map((r) => [refKey(r), r]),
	);
	return [...refs].flatMap(([k, r]) => {
		if (open.has(k)) return [];
		try {
			const state = gh([
				"api",
				`repos/${r.repo}/issues/${r.number}`,
				"--jq",
				".state",
			]).trim();
			return state === "closed" ? [k] : [];
		} catch (e) {
			warn(
				`${k}: state unread, so neither a gate on it is stripped nor a child under it listed (${caught(e).message})`,
			);
			return [];
		}
	});
}

/** @param {string} tracker @param {SnapIssue[]} issues */
async function readCycles(tracker, issues) {
	const seeds = issues
		.filter(
			(i) =>
				i.blockedBy.some((b) => b.state === "open") ||
				gateRefsOf(i.body, tracker).length > 0,
		)
		.map((i) => ({ repo: tracker, number: i.number }));
	if (seeds.length === 0) return [];
	try {
		const { cycles } = await loops(seeds, { home: tracker });
		return cycles.map((c) => ({ members: c.members }));
	} catch (e) {
		warn(`${tracker}: wait graph unread (${caught(e).message})`);
		return [];
	}
}

/**
 * @param {string} tracker
 * @param {number} number
 * @param {unknown} command
 */
function readGateHistory(tracker, number, command) {
	try {
		return readHistory({
			repo: tracker,
			issue: number,
			command: typeof command === "string" ? command : null,
		});
	} catch (e) {
		warn(`${tracker}#${number}: gate history unread (${caught(e).message})`);
		return [];
	}
}

/**
 * @param {string} root
 * @param {string} tracker
 * @param {{stdout: string} | {error: string}} run
 * @returns {import("./lib/stale-run-plan.js").GateRow[]}
 */
function readGateRows(root, tracker, run) {
	const rows =
		"error" in run
			? undefined
			: orFallback(() => asObject(JSON.parse(run.stdout))?.rows, undefined);
	if (Array.isArray(rows))
		return narrowRows("check-gates.js rows", rows, (raw) => {
			const g = asObject(raw);
			return g &&
				typeof g.number === "number" &&
				typeof g.state === "string" &&
				typeof g.reading === "string"
				? [
						{
							number: g.number,
							state: g.state,
							reading: g.reading,
							closed: g.closed === true,
							detail: typeof g.detail === "string" ? g.detail : null,
							history: readGateHistory(tracker, g.number, g.command),
						},
					]
				: [];
		});
	warn(
		`check-gates.js in ${root}: no rows read, so no gate is judged (${"error" in run ? run.error : "no --json rows"})`,
	);
	return [];
}

/** @param {string} root @returns {string|null} */
function readPin(root) {
	if (isCoreHost(root)) return null;
	return labelPin(
		findPin(
			dataOrNull(readJson(path.join(root, ".claude", "settings.json"))),
			PLUGIN,
		),
	);
}

/**
 * @param {string} root
 * @param {{served: Set<string>, now: number}} at
 * @returns {Promise<SnapRepo>}
 */
async function gatherRepo(root, { served, now }) {
	const { tracker, fault } = readTracker(root);
	/** @type {SnapRepo} */
	const base = {
		root,
		tracker,
		fault,
		served: served.has(root),
		pin: null,
		bumps: [],
		frontier: [],
		issues: [],
		gates: [],
		checkFindings: [],
		containerRetags: [],
		staleClaims: [],
		claims: [],
		parkMarkers: [],
		closedRefs: [],
		watched: [],
		cycles: [],
	};
	if (tracker === null) return base;
	try {
		return { ...base, ...(await gatherTracked(root, tracker, now)) };
	} catch (e) {
		return { ...base, fault: `tracker unread: ${caught(e).message}` };
	}
}

/** @param {string} root @param {string} tracker @param {number} now */
async function gatherTracked(root, tracker, now) {
	const listed = readIssues(
		[`repos/${tracker}/issues?state=open&per_page=100`],
		root,
	);
	const edges = await readEdges(tracker, listed);
	const timelines = readTimelines(tracker, listed, now);
	const issues = listed.map((i) => ({
		...i,
		...edges.get(i.number),
		timeline: timelines.get(i.number) ?? [],
	}));
	const shortlist = await readShortlist(
		root,
		null,
		childScript("pick-next.js"),
	);
	const env = buildCheckoutEnv(root);
	const gateRun = await runCheckGates(root, {
		env,
		script: childScript("check-gates.js"),
	});
	const containers = runJson(
		"retire-stale-containers.js",
		["--dry-run", "--json"],
		root,
	);
	const claims = runJson("check-stale-claims.js", ["--json"], root);
	const store = listIssueClaims(root);
	return {
		pin: readPin(root),
		bumps: issues
			.filter((i) => i.title.startsWith(BUMP_TITLE))
			.map((i) => ({ number: i.number, assigned: i.assignees.length > 0 })),
		frontier:
			"error" in shortlist ? shortlist : shortlist.rows.map((r) => r.number),
		issues,
		watched: readIssues(
			[
				`repos/${tracker}/issues?state=closed&labels=${WATCH_CLOSED_LABEL}&per_page=100`,
			],
			root,
		),
		gates: readGateRows(root, tracker, gateRun),
		checkFindings: FINDING_CHECKS.flatMap((script) =>
			findingsOf(script, runJson(script, ["--json"], root)),
		),
		containerRetags: narrowRows(
			"retire-stale-containers.js stale",
			Array.isArray(containers?.stale) ? containers.stale : [],
			(n) => (typeof n === "number" ? [n] : []),
		),
		staleClaims: narrowRows(
			"check-stale-claims.js stale",
			Array.isArray(claims?.stale) ? claims.stale : [],
			(raw) => {
				const c = asObject(raw);
				return typeof c?.number === "number" && typeof c.ageDays === "number"
					? [
							{
								number: c.number,
								ageDays: c.ageDays,
								assignees: stringMembers(c.assignees),
							},
						]
					: [];
			},
		),
		claims: store && !store.why ? store.claims : null,
		parkMarkers: readParkMarkers(root).map((m) => ({
			sessionId: m.sessionId,
			issues: m.issues,
			...(m.cause ? { cause: m.cause } : {}),
		})),
		closedRefs: readClosedRefs(tracker, issues),
		cycles: await readCycles(tracker, issues),
	};
}

/** @returns {Set<string>} */
function readServed() {
	const control = readControlChecked(warn).control;
	return new Set(
		control ? scopeRoots(control.scope, readExclusionWhy).roots : [],
	);
}

/** @param {string} coreRoot */
function readLatestRelease(coreRoot) {
	try {
		const { readReleaseTags } = require("./lib/release-tags.js");
		return readReleaseTags(coreRoot).at(-1) ?? null;
	} catch (e) {
		warn(`release tags unread, so no pin reads behind (${caught(e).message})`);
		return null;
	}
}

/**
 * @param {number|null} n
 * @param {string} tracker
 * @param {string} what
 * @returns {import("./lib/stale-run-plan.js").TicketState|null}
 */
function readTicketState(n, tracker, what) {
	if (n === null) return null;
	try {
		const state = asObject(
			ghJson([
				"issue",
				"view",
				String(n),
				"--repo",
				tracker,
				"--json",
				"state",
			]),
		)?.state;
		const lower = String(state).toLowerCase();
		if (lower !== "open" && lower !== "closed")
			throw new Error(`state reads ${String(state)}, neither open nor closed`);
		return { number: n, state: lower };
	} catch (e) {
		warn(
			`${tracker}#${n}: ${what} state unread, so no close disposes its keys (${caught(e).message})`,
		);
		return null;
	}
}

/**
 * @param {import("./lib/stale-run-plan.js").RunRow|null} previous
 * @param {string} tracker
 */
function readCauseStates(previous, tracker) {
	/** @type {Record<string, import("./lib/stale-run-plan.js").TicketState>} */
	const states = {};
	for (const [sig, t] of Object.entries(previous?.causes ?? {})) {
		const state = readTicketState(t.number, tracker, "cause ticket");
		if (state) states[sig] = state;
	}
	return states;
}

/**
 * @param {{home: string, coreRoot: string, now: Date}} at
 * @returns {Promise<import("./lib/stale-run-plan.js").Snapshot>}
 */
async function gather({ home, coreRoot, now }) {
	const coreTracker = readTracker(coreRoot).tracker;
	if (coreTracker === null)
		throw new Error(`no tracker resolves for ${coreRoot}`);
	const previous = record.readNewestRow(record.recordPath());
	const served = readServed();
	const live = listedSessionIds();
	const repos = [];
	for (const root of readAdopterCheckouts(home).included)
		repos.push(await gatherRepo(root, { served, now: now.getTime() }));
	return {
		now: now.toISOString(),
		coreTracker,
		latestRelease: readLatestRelease(coreRoot),
		liveSessions: live.ids ? [...live.ids] : null,
		previous,
		hub: readTicketState(previous?.hub.number ?? null, coreTracker, "hub"),
		causes: readCauseStates(previous, coreTracker),
		repos,
	};
}

/**
 * @param {string} repo
 * @param {number} n
 * @param {string} was
 * @param {string} body
 */
function replaceBody(repo, n, was, body) {
	const live = asObject(
		ghJson(["issue", "view", String(n), "--repo", repo, "--json", "body"]),
	)?.body;
	if (!plan.bodyUnchanged(typeof live === "string" ? live : "", was))
		return false;
	refresh(n, body, { repo });
	return true;
}

/** @param {string} repo @param {number} n @param {string[]} args */
const issue = (repo, n, args) =>
	gh([
		"issue",
		...args.slice(0, 1),
		String(n),
		"--repo",
		repo,
		...args.slice(1),
	]);

/** @typedef {{[K in Act["kind"]]: (a: Extract<Act, {kind: K}>) => boolean|void}} ActAppliers */

/** @type {ActAppliers} */
const APPLY = {
	discharge(a) {
		for (const step of plan.reopenSteps(a)) issue(a.repo, a.number, step);
		const stripped = replaceBody(a.repo, a.number, a.wasBody, a.body);
		recordJudged(
			loopFiles().gates,
			{ root: a.root, number: a.number, seen: a.seen, now: clockNow() },
			warn,
		);
		return stripped;
	},
	unblock(a) {
		const id = gh([
			"api",
			`repos/${a.blocker.repo}/issues/${a.blocker.number}`,
			"--jq",
			".id",
		]).trim();
		gh([
			"api",
			"-X",
			"DELETE",
			`repos/${a.repo}/issues/${a.number}/dependencies/blocked_by/${id}`,
		]);
	},
	"strip-gate"(a) {
		return replaceBody(a.repo, a.number, a.wasBody, a.body);
	},
	release(a) {
		issue(a.repo, a.number, [
			"edit",
			...a.assignees.flatMap((l) => ["--remove-assignee", l]),
		]);
		const r = releaseIssue(a.number, { sessionId: a.sessionId }, a.root);
		if (r.status === "failed")
			throw new Error(`arbiter claim not released: ${caught(r.error).message}`);
	},
	retag(a) {
		runJson("retire-stale-containers.js", ["--json"], a.root);
	},
};

/** @param {Act} a @returns {{done: string} | {failed: string}} */
function applyAct(a) {
	let stripped;
	try {
		stripped = /** @type {(a: Act) => boolean|void} */ (APPLY[a.kind])(a);
	} catch (e) {
		warn(`${plan.actText(a)} — failed: ${caught(e).message}`);
		return { failed: plan.failedText(a, caught(e).message) };
	}
	const note = plan.actComment(a, { stripped: stripped === true });
	try {
		if (note) issue(a.repo, note.number, ["comment", "--body", note.text]);
	} catch (e) {
		warn(`${plan.actText(a)} — its comment not posted: ${caught(e).message}`);
	}
	return { done: plan.actText(a) };
}

const ORIGIN = originLabel("stale-run");

/** @param {string} repo */
function ensureOriginLabel(repo) {
	const label = ORIGIN_LABELS.find((l) => l.name === ORIGIN);
	if (!label) throw new Error(`${ORIGIN} is not in the origin label plan`);
	gh([
		"label",
		"create",
		label.name,
		"--repo",
		repo,
		"--color",
		label.color,
		"--description",
		label.description,
		"--force",
	]);
}

/**
 * @param {Set<string>} labelled
 * @param {{title: string, body: string, repo: string}} f
 */
function file(labelled, { title, body, repo }) {
	if (!labelled.has(repo)) {
		ensureOriginLabel(repo);
		labelled.add(repo);
	}
	return fileOrRefresh({
		title,
		labels: [ORIGIN],
		takes: plan.HUB_TAKES,
		body,
		repo,
	});
}

/**
 * @param {import("./lib/stale-run-plan.js").Plan} p
 * @param {import("./lib/stale-run-plan.js").Snapshot} snap
 * @param {Set<string>} labelled
 * @param {import("./lib/stale-run-plan.js").ActOutcomes} acts
 */
function applyHub(p, snap, labelled, acts) {
	const hub = plan.hubNext(p, snap.hub, acts);
	say(`hub: ${hub.action}`);
	if (hub.action === "close") issue(snap.coreTracker, hub.number, ["close"]);
	let filed = null;
	if (hub.action === "refresh") {
		const written = file(labelled, {
			title: plan.HUB_TITLE,
			body: plan.buildHubBody(p, acts),
			repo: snap.coreTracker,
		});
		say(written.text);
		filed = written.number;
	}
	return plan.hubAfter(p, hub, {
		filed,
		before: snap.hub?.state === "open" ? snap.hub.number : null,
	});
}

/**
 * @param {import("./lib/stale-run-plan.js").Plan} p
 * @param {import("./lib/stale-run-plan.js").Snapshot} snap
 */
function apply(p, snap) {
	const outcomes = p.acts.map(applyAct);
	/** @type {import("./lib/stale-run-plan.js").ActOutcomes} */
	const acts = {
		done: outcomes.flatMap((o) => ("done" in o ? [o.done] : [])),
		failed: outcomes.flatMap((o) => ("failed" in o ? [o.failed] : [])),
	};
	/** @type {Set<string>} */
	const labelled = new Set();
	const written = p.filings.map((f) => {
		try {
			return file(labelled, { title: f.title, body: f.body, repo: f.tracker });
		} catch (e) {
			warn(`${f.title} — not filed: ${caught(e).message}`);
			return null;
		}
	});
	const filings = p.filings.flatMap((f, i) => {
		const w = written[i];
		return w ? [`${f.title}: ${w.text}`] : [];
	});
	const causes = plan.filedCauses(
		p.filings,
		written.map((w) => w?.number ?? null),
	);
	const hub = applyHub(p, snap, labelled, acts);
	return { acts: acts.done, filings, hub, causes };
}

/** @param {import("./lib/stale-run-plan.js").Plan} p */
function printPlan(p) {
	for (const l of p.repoLines) say(l);
	for (const l of p.lines) say(`${l.cls}  ${l.text}`);
	for (const o of p.owed) say(`owed  ${o.text}`);
	for (const t of p.unread) say(`unread  ${t}`);
	for (const a of p.acts) say(`would: ${plan.actText(a)}`);
	for (const f of p.filings) say(`would file or refresh: ${f.title}`);
}

/** @param {{dryRun: boolean}} opts @returns {Promise<number>} */
async function runStaleTicket({ dryRun }) {
	const coreRoot = hostRoot();
	const snap = await gather({
		home: homeDir(),
		coreRoot,
		now: new Date(clockNow()),
	});
	const p = plan.planStaleRun(snap);
	printPlan(p);
	if (dryRun) {
		say(`hub: ${plan.hubNext(p, snap.hub, plan.NO_OUTCOMES).action}`);
		say("--dry-run: nothing written.");
		return 0;
	}
	record.appendRow(
		record.recordPath(),
		plan.buildRunRow(p, snap, apply(p, snap)),
	);
	return 0;
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv = process.argv.slice(2)) {
	const { flags } = parseOrExit(argv, {
		usage: USAGE,
		flags: { "--dry-run": "boolean" },
	});
	return runStaleTicket({ dryRun: flags["--dry-run"] === true }).catch(failed);
}

/** @param {unknown} e */
function failed(e) {
	warn(`stale-ticket run: ${caught(e).message}`);
	return 1;
}

module.exports = { main };

if (require.main === module)
	main().then(
		(code) => {
			process.exitCode = code;
		},
		(e) => {
			process.exitCode = failed(e);
		},
	);
