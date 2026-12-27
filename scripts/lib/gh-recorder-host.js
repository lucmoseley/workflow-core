const { readBodyFile } = require("./body-file.js");
const os = require("node:os");
const { gitOrNull, HOOK_GIT_TIMEOUT_MS } = require("./git.js");

/** @param {string} dir */
const readOriginUrl = (dir) =>
	gitOrNull(["-C", dir, "config", "--get", "remote.origin.url"], {
		timeout: HOOK_GIT_TIMEOUT_MS,
	})?.trim() ?? "";

const issueClaims = () => require("./arbiter-issue-claims.js");

/**
 * @returns {Omit<import("./gh-call-acts.js").ActsPorts &
 *   import("./issue-claim-hook.js").ClaimPorts, "session" | "env" | "root">}
 */
function buildHostPorts() {
	// workflow-core#6035
	return {
		home: os.homedir(),
		originUrl: readOriginUrl,
		readFile: readBodyFile,
		claimIssue: (n, sessionId) => {
			issueClaims().claimIssue(n, { sessionId });
		},
		releaseIssue: (n, sessionId) => {
			issueClaims().releaseIssue(n, { sessionId });
		},
		recordComment: (id) => {
			try {
				require("./posted-comments.mts").recordPostedComment(id);
			} catch (e) {
				require("./arbiter-core.js").logError("record posted comment", e);
			}
		},
		recordAct: (act, sessionId) => {
			try {
				require("./arbiter-ledger.js").recordAct(act, sessionId);
			} catch (e) {
				require("./arbiter-core.js").logError("record act", e);
			}
		},
	};
}

module.exports = { buildHostPorts };
