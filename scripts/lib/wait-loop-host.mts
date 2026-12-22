import { createRequire } from "node:module";
import type { HostEnv } from "./core-contract.js";
import type { IdleWaitPorts } from "./idle-wait.mts";

const require = createRequire(import.meta.url);

export function buildHostPorts({ root, log }: HostEnv): IdleWaitPorts {
	return {
		readOwnCommits: (session) => {
			const { readCommitsBy }: typeof import("./arbiter-ledger.js") =
				require("./arbiter-ledger.js");
			const commits = readCommitsBy(session, root);
			if (commits === null)
				log("commit ledger unreadable — no commit read as this session's own");
			return commits ?? [];
		},
	};
}
