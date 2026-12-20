import { readCommitsBy } from "./arbiter-ledger.js";
import type { HostEnv } from "./core-contract.js";
import type { IdleWaitPorts } from "./idle-wait.mts";

export function buildHostPorts({ root, log }: HostEnv): IdleWaitPorts {
	return {
		readOwnCommits: (session) => {
			const commits = readCommitsBy(session, root);
			if (commits === null)
				log("commit ledger unreadable — no commit read as this session's own");
			return commits ?? [];
		},
	};
}
