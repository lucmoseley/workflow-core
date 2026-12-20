#!/usr/bin/env node
// #5865

const { runCheck, brokenError } = require("./lib/check");
const { runLinkSync } = require("./lib/link-writer.js");
const {
	gh,
	ghJson,
	ghApiSlurp,
	ISSUE_LIST_LIMIT,
	parseErrLine,
	raiseGhFailure,
} = require("./lib/gh");
const {
	buildArchiveContainerTitle,
	isArchiveContainerTitle,
	subIssueTotal,
} = require("./lib/issue-tree");
const { objectsOrThrow } = require("./lib/json-shape.mts");

/** @param {string | undefined} state */
const isClosed = (state) => (state ?? "").toLowerCase() === "closed";

const SUB_ISSUE_CAP = 100;

const CONTAINER_FIELDS = /** @type {const} */ ({
	number: "number",
	title: "string",
	state: "string",
});

runCheck({
	name: "archive-closed-children",
	usage: "node archive-closed-children.js <map> [--dry-run] [--json]",
	flags: ["--dry-run"],
	run: runBody,
});

/** @typedef {{number: number, id: number, state: string}} Container */

/**
 * @typedef {Container & {title: string, pull_request?: unknown,
 *   sub_issues_summary?: unknown}} SubIssue
 */

/**
 * @param {unknown} rows
 * @param {string} what
 * @returns {SubIssue[]}
 */
function parseSubIssues(rows, what) {
	return objectsOrThrow(rows, what, {
		number: "number",
		id: "number",
		state: "string",
	}).map((r) => {
		const { number, id, state, title, pull_request, sub_issues_summary } = r;
		return {
			number,
			id,
			state,
			title: typeof title === "string" ? title : "",
			pull_request,
			sub_issues_summary,
		};
	});
}

/**
 * @param {string} title
 * @returns {Container | null}
 */
function findOrphanContainer(title) {
	const what = `the issues titled "${title}"`;
	/** @type {import("./lib/json-shape.mts").RowOf<typeof CONTAINER_FIELDS>[]} */
	let rows;
	try {
		rows = objectsOrThrow(
			ghJson([
				"issue",
				"list",
				"--state",
				"all",
				"--search",
				`in:title "${title}"`,
				"--json",
				"number,title,state",
				"--limit",
				String(ISSUE_LIST_LIMIT),
			]),
			what,
			CONTAINER_FIELDS,
		);
	} catch (e) {
		return raiseGhFailure(
			e,
			"No child was archived; the archival container could not be searched for.",
		);
	}
	const match = rows
		.filter((r) => r.title === title)
		.sort((a, b) => a.number - b.number)[0];
	if (!match) return null;
	return {
		number: match.number,
		state: match.state,
		id: readDatabaseId(
			match.number,
			`#${match.number} is the archival container but its database id could not be read. No child was archived.`,
		),
	};
}

/**
 * @param {number} number
 * @param {string} conclusion
 * @returns {number}
 */
function readDatabaseId(number, conclusion) {
	/** @type {unknown} */
	let id;
	try {
		id = ghJson([
			"api",
			`repos/{owner}/{repo}/issues/${number}`,
			"--jq",
			".id",
		]);
	} catch (e) {
		return raiseGhFailure(e, conclusion);
	}
	if (typeof id !== "number")
		throw brokenError(
			`GitHub gave no database id for #${number}. ${conclusion}`,
		);
	return id;
}

/**
 * @typedef {{index: number, title: string, container: Container | null,
 *   alreadyLinked: boolean, orphan: boolean, room: number}} Slot
 */

/**
 * Fills container 1, then 2, 3… — each takes the closed children its room
 * holds, and a cap refusal rolls the rest into the next (#8327).
 * @param {{ctx: import("./lib/check").Ctx, map: number, kids: SubIssue[],
 *   closedDirect: SubIssue[], dryRun: boolean, failSay: FailSay}} a
 */
function walkSlots({ ctx, map, kids, closedDirect, dryRun, failSay }) {
	/** @type {number[]} */
	const standing = [];
	/** @type {{slot: Slot, batch: SubIssue[]}[]} */
	const planned = [];
	/** @type {FilledSlot[]} */
	const filled = [];
	let pending = closedDirect;
	for (let index = 1; ; index++) {
		const slot = locateSlot(kids, map, index);
		if (!slot.container && pending.length === 0) break;
		if (slot.container) standing.push(slot.container.number);
		const batch = pending.slice(0, Math.max(slot.room, 0));
		pending = pending.slice(batch.length);
		if (batch.length === 0 && !needsRepair(slot)) continue;
		if (dryRun) {
			planned.push({ slot, batch });
			continue;
		}
		const r = fillSlot({ ctx, map, slot, batch, failSay });
		filled.push(r);
		if (r.created && r.moved.length === 0 && r.refused.length > 0) {
			failCapped(r, pending, failSay);
			break;
		}
		pending = [...r.refused, ...pending];
	}
	return { standing, planned, filled };
}

/** @param {Slot} slot */
function needsRepair({ container, orphan }) {
	return !!container && (orphan || !isClosed(container.state));
}

/**
 * @param {FilledSlot} r
 * @param {SubIssue[]} pending
 * @param {FailSay} failSay
 */
function failCapped(r, pending, failSay) {
	for (const k of [...r.refused, ...pending])
		failSay(
			"ARCHIVE-MOVE-FAILED",
			`#${k.number} could not be moved into #${r.containerNumber}: GitHub refused even a new container at the 100-sub-issue cap`,
			{ child: k.number, container: r.containerNumber },
		);
}

/**
 * @param {number} map
 * @param {SubIssue[]} kids
 * @param {number[]} standing
 * @param {string} containerLikeNote
 */
function noteNothingToArchive(map, kids, standing, containerLikeNote) {
	if (kids.length === 0 && standing.length === 0)
		return `#${map} has no sub-issues at all — nothing to archive.`;
	const stands =
		standing.length > 0
			? ` (container ${standing.map((n) => `#${n}`).join(", ")} already stands.)`
			: "";
	return `#${map} has no closed direct children — nothing to archive.${stands}${containerLikeNote}`;
}

/** @param {import("./lib/check").Ctx} ctx */
function runBody(ctx) {
	const map = readMapArg(ctx);
	const dryRun = ctx.has("--dry-run");

	const kids = readSubIssues(map, "No child was archived.");
	const { containerLike, closedDirect } = sortClosedChildren(kids, map);
	const containerLikeNote = noteContainerLike(containerLike);

	/** @param {string} tag @param {string} message @param {object} data */
	const failSay = (tag, message, data) => {
		ctx.fail(tag, message, data);
		ctx.say(`  ${tag}  ${message}`);
	};

	const { standing, planned, filled } = walkSlots({
		ctx,
		map,
		kids,
		closedDirect,
		dryRun,
		failSay,
	});

	if (planned.length === 0 && filled.length === 0)
		return archiveResult(
			noteNothingToArchive(map, kids, standing, containerLikeNote),
			{
				map,
				moved: [],
				skipped7Layers: [],
				container: standing.at(-1) ?? null,
			},
		);

	if (dryRun) return dryRunResult({ ctx, map, planned, containerLikeNote });

	const moved = filled.flatMap((f) => f.moved);
	const skipped7Layers = filled.flatMap((f) => f.skipped7Layers);
	const into = [...new Set(filled.map((f) => `#${f.containerNumber}`))];
	const after = readSubIssues(
		map,
		`${moved.length} issue(s) moved into ${into.join(", ")}; the map's post-archive state could not be re-read.`,
	);
	verifyArchived({
		map,
		after,
		skipped7Layers,
		containerLike,
		filled,
		failSay,
	});

	return archiveResult(
		`moved ${moved.length} closed child(ren) of #${map} into ${into.join(", ")}` +
			(skipped7Layers.length > 0
				? `; left ${skipped7Layers.length} at 7 layers deep as direct children`
				: "") +
			containerLikeNote +
			".",
		{
			map,
			container: filled.at(-1)?.containerNumber ?? null,
			containers: filled.map((f) => f.containerNumber),
			moved,
			skipped7Layers,
			created: filled.some((f) => f.created),
		},
	);
}

/**
 * @typedef {{containerNumber: number, created: boolean, moved: number[],
 *   skipped7Layers: number[], refused: SubIssue[], expectLinked: boolean,
 *   closeFailed: boolean}} FilledSlot
 */

/**
 * @param {{ctx: import("./lib/check").Ctx, map: number, slot: Slot,
 *   batch: SubIssue[], failSay: FailSay}} a
 * @returns {FilledSlot}
 */
function fillSlot({ ctx, map, slot, batch, failSay }) {
	const { container, alreadyLinked, orphan, title } = slot;
	const { containerNumber, created } = ensureContainer({
		ctx,
		map,
		title,
		container,
		orphan,
	});

	/** @type {ArchiveStep} */
	const archive = { ctx, map, containerNumber, failSay };

	const { moved, skipped7Layers, refused } = moveChildren({
		...archive,
		closedDirect: batch,
	});

	const needsLink = created || orphan;
	const needsClose = created || !isClosed(container?.state);
	const { linked, linkFailed } = linkContainer({
		...archive,
		needsLink,
		alreadyLinked,
		movedCount: moved.length,
	});

	const closeFailed = closeContainer({ ...archive, linked, needsClose });
	return {
		containerNumber,
		created,
		moved,
		skipped7Layers,
		refused,
		expectLinked: linked && !linkFailed,
		closeFailed,
	};
}

/**
 * @param {string} okLine
 * @param {object} data
 */
function archiveResult(okLine, data) {
	return { okLine, noun: "issue(s) that could not be archived", data };
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @returns {number}
 */
function readMapArg(ctx) {
	const mapArg = ctx.args[0];
	if (!mapArg || !/^\d+$/.test(mapArg))
		ctx.usageError("give the map's issue number as the first argument.");
	return Number(mapArg);
}

/**
 * @param {number} map
 * @param {string} conclusion
 * @returns {SubIssue[]}
 */
function readSubIssues(map, conclusion) {
	try {
		return parseSubIssues(
			ghApiSlurp([`repos/{owner}/{repo}/issues/${map}/sub_issues`]),
			`#${map}'s sub-issues`,
		);
	} catch (e) {
		return raiseGhFailure(e, conclusion);
	}
}

/**
 * @param {SubIssue[]} kids
 * @param {number} map
 * @param {number} index
 * @returns {Slot}
 */
function locateSlot(kids, map, index) {
	const title = buildArchiveContainerTitle(map, index);
	const linked = kids.find((k) => k.title === title);
	if (linked)
		return {
			index,
			title,
			container: linked,
			alreadyLinked: true,
			orphan: false,
			room: SUB_ISSUE_CAP - subIssueTotal(linked),
		};
	const container = findOrphanContainer(title);
	const held = container
		? readSubIssues(
				container.number,
				`#${container.number} is the archival container but its sub-issues could not be read. No child was archived into it.`,
			).length
		: 0;
	return {
		index,
		title,
		container,
		alreadyLinked: false,
		orphan: !!container,
		room: SUB_ISSUE_CAP - held,
	};
}

/**
 * @param {SubIssue[]} kids
 * @param {number} map
 * @returns {{containerLike: SubIssue[], closedDirect: SubIssue[]}}
 */
function sortClosedChildren(kids, map) {
	const closedDirectAll = kids.filter(
		(k) =>
			k.state === "closed" &&
			!k.pull_request &&
			!isArchiveContainerTitle(k.title, map),
	);
	const containerLike = closedDirectAll.filter((k) => subIssueTotal(k) > 0);
	const closedDirect = closedDirectAll.filter(
		(k) => !containerLike.includes(k),
	);
	return { containerLike, closedDirect };
}

/**
 * @param {SubIssue[]} containerLike
 * @returns {string}
 */
function noteContainerLike(containerLike) {
	return containerLike.length > 0
		? ` (left ${containerLike.length} closed direct child(ren) alone — already holding sub-issues of their own: ${containerLike.map((k) => `#${k.number}`).join(", ")})`
		: "";
}

/**
 * @param {{ctx: import("./lib/check").Ctx, map: number,
 *   planned: {slot: Slot, batch: SubIssue[]}[], containerLikeNote: string}} a
 */
function dryRunResult({ ctx, map, planned, containerLikeNote }) {
	for (const { slot, batch } of planned) {
		const into = slot.container
			? `#${slot.container.number}`
			: `a new archival container "${slot.title}"`;
		ctx.say(
			batch.length > 0
				? `would move ${batch.length} closed child(ren) of #${map} into ${into}: ${batch
						.map((k) => `#${k.number}`)
						.join(", ")}`
				: `would link and/or close ${into} — no new closed child(ren) to move`,
		);
	}
	if (containerLikeNote) ctx.say(containerLikeNote.trim());
	const count = planned.reduce((n, p) => n + p.batch.length, 0);
	return archiveResult(
		`${count} issue(s) named above; --dry-run wrote nothing.`,
		{
			map,
			moved: [],
			skipped7Layers: [],
			container: planned.at(-1)?.slot.container?.number ?? null,
			dryRun: true,
		},
	);
}

/**
 * @param {{ctx: import("./lib/check").Ctx, map: number, title: string, container: Container | null, orphan: boolean}} a
 * @returns {{containerNumber: number, created: boolean}}
 */
function ensureContainer({ ctx, map, title, container, orphan }) {
	if (!container)
		return {
			containerNumber: createContainer(ctx, map, title).number,
			created: true,
		};
	if (orphan)
		ctx.say(
			`found #${container.number} ${title} unlinked from #${map} — reusing it`,
		);
	return { containerNumber: container.number, created: false };
}

/**
 * @param {import("./lib/check").Ctx} ctx
 * @param {number} map
 * @param {string} title
 * @returns {{number: number, id: number}}
 */
function createContainer(ctx, map, title) {
	let url;
	try {
		url = gh([
			"issue",
			"create",
			"--title",
			title,
			"--body",
			`Archival container for the closed children of #${map} — holds no work of its own (docs/agents/issue-tracker.md §Two dependency graphs). Created by scripts/archive-closed-children.js.`,
		]).trim();
	} catch (e) {
		return raiseGhFailure(
			e,
			"No child was archived; no container was created.",
		);
	}
	const m = /\/issues\/(\d+)\s*$/.exec(url);
	if (!m)
		throw brokenError(
			`gh issue create printed no issue URL (got '${url}') — no container was created.`,
		);
	const number = Number(m[1]);
	const id = readDatabaseId(
		number,
		`#${number} was created but its database id could not be read — link and close it by hand.`,
	);
	ctx.say(`created #${number} ${title}`);
	return { number, id };
}

/**
 * @callback FailSay
 * @param {string} tag
 * @param {string} message
 * @param {object} data
 * @returns {void}
 */

/**
 * @typedef {{ctx: import("./lib/check").Ctx, map: number,
 *   containerNumber: number, failSay: FailSay}} ArchiveStep
 */

/**
 * @param {ArchiveStep & {closedDirect: SubIssue[]}} a
 * @returns {{moved: number[], skipped7Layers: number[], refused: SubIssue[]}}
 */
function moveChildren({ ctx, map, containerNumber, closedDirect, failSay }) {
	const moved = [];
	const skipped7Layers = [];
	for (const [i, child] of closedDirect.entries()) {
		const r = runLinkSync(
			"sub-issue",
			[String(containerNumber), String(child.number), "--replace-parent"],
			{ repo: "{owner}/{repo}" },
		);
		if (r.warning) ctx.say(`  ${r.warning}`);
		if (r.code === 0) {
			moved.push(child.number);
			ctx.say(`  moved #${child.number} into #${containerNumber}`);
		} else {
			if (r.reason === "layers") {
				skipped7Layers.push(child.number);
				ctx.say(
					`  left #${child.number} as a direct child of #${map} — its own subtree is already 7 layers deep`,
				);
				continue;
			}
			if (r.reason === "cap") {
				ctx.say(
					`  #${containerNumber} is at GitHub's 100-sub-issue cap — rolling the rest into the next container`,
				);
				return { moved, skipped7Layers, refused: closedDirect.slice(i) };
			}
			failSay(
				"ARCHIVE-MOVE-FAILED",
				`#${child.number} could not be moved into #${containerNumber}: ${r.err}`,
				{ child: child.number, container: containerNumber },
			);
		}
	}
	return { moved, skipped7Layers, refused: [] };
}

/**
 * @param {ArchiveStep & {needsLink: boolean, alreadyLinked: boolean,
 *   movedCount: number}} a
 * @returns {{linked: boolean, linkFailed: boolean}}
 */
function linkContainer({
	ctx,
	map,
	containerNumber,
	needsLink,
	alreadyLinked,
	movedCount,
	failSay,
}) {
	let linked = alreadyLinked;
	let linkFailed = false;
	if (!needsLink) return { linked, linkFailed };
	const r = runLinkSync("sub-issue", [String(map), String(containerNumber)], {
		repo: "{owner}/{repo}",
	});
	if (r.warning) ctx.say(`  ${r.warning}`);
	if (r.code === 0) linked = true;
	else {
		linkFailed = true;
		failSay(
			"ARCHIVE-LINK-FAILED",
			`#${containerNumber} could not be linked under #${map}: ${r.err} — it holds ${movedCount} moved issue(s) but is not yet part of the map; a re-run will find it by title and retry`,
			{ container: containerNumber, map },
		);
	}
	return { linked, linkFailed };
}

/**
 * @param {ArchiveStep & {linked: boolean, needsClose: boolean}} a
 * @returns {boolean}
 */
function closeContainer({
	ctx,
	map,
	containerNumber,
	linked,
	needsClose,
	failSay,
}) {
	let closeFailed = false;
	if (linked && needsClose) {
		try {
			gh([
				"issue",
				"close",
				String(containerNumber),
				"--comment",
				"Archival container — holds no work of its own.\n\n**Outstanding:** none.",
			]);
		} catch (e) {
			closeFailed = true;
			failSay(
				"ARCHIVE-CLOSE-FAILED",
				`#${containerNumber} could not be closed: ${parseErrLine(e)} — a re-run will retry`,
				{ container: containerNumber },
			);
		}
	} else if (needsClose && !linked) {
		ctx.say(
			`  left #${containerNumber} open — it is not yet linked under #${map}, so closing it now would hide it from the map with no way back`,
		);
	}
	return closeFailed;
}

/**
 * @param {{map: number, after: SubIssue[], skipped7Layers: number[],
 *   containerLike: SubIssue[], filled: FilledSlot[], failSay: FailSay}} a
 */
function verifyArchived({
	map,
	after,
	skipped7Layers,
	containerLike,
	filled,
	failSay,
}) {
	const stillDirectClosed = after.filter(
		(k) =>
			k.state === "closed" &&
			!k.pull_request &&
			!isArchiveContainerTitle(k.title, map),
	);
	for (const k of stillDirectClosed) {
		if (skipped7Layers.includes(k.number)) continue;
		if (containerLike.some((c) => c.number === k.number)) continue;
		failSay(
			"ARCHIVE-VERIFY-FAILED",
			`#${k.number} is still a direct closed child of #${map} after archiving`,
			{ child: k.number, map },
		);
	}

	for (const { containerNumber, expectLinked, closeFailed } of filled) {
		if (!expectLinked) continue;
		const containerAfter = after.find((k) => k.number === containerNumber);
		if (!containerAfter) {
			failSay(
				"ARCHIVE-VERIFY-FAILED",
				`#${containerNumber} is not a direct child of #${map} after archiving`,
				{ container: containerNumber, map },
			);
		} else if (containerAfter.state !== "closed" && !closeFailed) {
			failSay(
				"ARCHIVE-VERIFY-FAILED",
				`#${containerNumber} is a direct child of #${map} but is not closed`,
				{ container: containerNumber, map },
			);
		}
	}
}
