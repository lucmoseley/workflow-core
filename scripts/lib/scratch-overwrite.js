const path = require("node:path");
const { normAbs } = require("./shell-parse.js");
const { reviewSuffix, segment } = require("./review-suffix.js");
const { SCRATCH_DIR } = require("./scratch-dir.js");
const { agentStem, hasStemEnding } = require("./scratch-stem.mts");
const { isReviewArtefactPath } = require("./review-artefact.mts");

/**
 * @typedef {{ path: string, has: (target: string) => boolean | null,
 *   add: (target: string) => boolean }} ScratchRecord
 * @typedef {import("./core-contract.js").CoreContext & {
 *   scratchRecord: (sid: string) => ScratchRecord | null,
 * }} ScratchContext
 */

/**
 * @param {string} given
 * @param {ScratchContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(given, ctx) {
	if (!given.includes(SCRATCH_DIR)) return null;
	const target = normAbs(
		given.startsWith("/") ? given : `${ctx.cwd || ctx.fallbackCwd}/${given}`,
	);
	if (!target.includes(`/${SCRATCH_DIR}`)) return null;
	if (!ctx.session) {
		ctx.log("no session id — a scratch write allowed unrecorded");
		return null;
	}
	const record = ctx.scratchRecord(segment(ctx.session));
	if (!record) {
		ctx.log("repo root unresolved — a scratch write allowed unrecorded");
		return null;
	}
	const ours = record.has(target);
	if (ours === null) {
		ctx.log(
			`scratch record ${record.path} unreadable — a scratch write allowed unchecked`,
		);
		return null;
	}
	if (ours) return null;
	if (!record.add(target)) {
		ctx.log(
			`scratch record ${record.path} unwritable — a scratch write allowed unrecorded`,
		);
		return null;
	}
	if (!ctx.exists(target)) return null;
	const name = splitName(target);
	if (
		hasStemEnding(name.base, ctx.session, ctx.agent) ||
		isReviewArtefactPath(target, ctx.session)
	)
		return null;
	return {
		deny: ctx.corePaths(
			`Refused once: this \`Write\` replaces \`${target}\`, which already exists and which this session has not written. \`.claude/tmp/\` takes no file claims and keeps no versions, so if a neighbour wrote it, its bytes would be gone for good. Write ${buildInstead(name, ctx)} (\`docs/agents/rules/job-dir-scratch.txt\`). If you know the file is yours, re-send this same call: it goes through, and this path is not refused again this session.`,
		),
	};
}

/** @param {string} target */
function splitName(target) {
	const dir = path.dirname(target);
	const file = path.basename(target);
	const dot = file.lastIndexOf(".");
	return dot > 0
		? { dir, base: file.slice(0, dot), ext: file.slice(dot) }
		: { dir, base: file, ext: "" };
}

/**
 * @param {{ dir: string, base: string, ext: string }} name
 * @param {ScratchContext} ctx
 * @returns {string}
 */
function buildInstead({ dir, base, ext }, ctx) {
	const stem = ctx.agent ? agentStem(ctx.session, ctx.agent) : null;
	return stem
		? `\`${dir}/${base}-${stem}${ext}\` instead — your scratch stem, which keeps your names apart from your sibling agents'`
		: `\`${dir}/${base}${reviewSuffix(ctx.session)}${ext}\` instead — scratch names carry the session's first eight id characters so two sessions on one issue never pick the same one`;
}

module.exports = { field: "file_path", noun: "write", decide };
