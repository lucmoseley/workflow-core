/**
 * @param {import("./core-contract.js").HostEnv} env
 * @returns {import("./idle-wait.js").IdleWaitPorts}
 */
function buildHostPorts({ root, log }) {
	return {
		isOwnCommit: (session, sha) => {
			const commits = require("./arbiter-ledger.js").readCommitsBy(
				session,
				root,
			);
			if (commits === null)
				log("commit ledger unreadable — no commit read as this session's own");
			return (commits ?? []).some((own) => own.startsWith(sha));
		},
	};
}

module.exports = { buildHostPorts };
