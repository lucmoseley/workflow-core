import { createRequire } from "node:module";
import type { KitContext } from "./kit-context.js";

const require = createRequire(import.meta.url);

export interface Mark {
	unit: string;
	kills: number;
}

export interface ScopeKillPorts {
	scopeKills: () => Mark | null;
	tellMark: (
		names: [string, ...string[]],
		next: (seen: Mark | null) => Mark | null,
	) => void;
}

export function killNotice(
	key: KitContext["key"],
	{
		scopeKills,
		tellMark,
		log,
	}: ScopeKillPorts & { log: (what: string) => void },
): string | null {
	const now = scopeKills();
	if (!now) return null;
	if (!key) {
		log("no session_id in payload — a scope kill went unsaid");
		return null;
	}
	let fresh = 0;
	tellMark([`${key.sid}-${key.agent}`, `${key.sid}-main`], (seen) => {
		fresh = now.kills - (seen?.unit === now.unit ? seen.kills : 0);
		return fresh > 0 ? now : null;
	});
	if (fresh <= 0) return null;
	const { MEMORY_MAX_BYTES } = require("./session-scope.js");
	const { NO_WORSE_METHOD, largeJobCommand } =
		require("./large-slot.mts") as typeof import("./large-slot.mts");
	return `The kernel killed ${fresh} process(es) in this session's scope since you were last told: the scope hit its own ${MEMORY_MAX_BYTES / 1024 ** 3} GiB memory cap. A job you are running may be dead, or its output incomplete or wrong. List the victims: journalctl -k | grep 'oom_memcg=.*/${now.unit},'. A job that cannot be split runs as \`${largeJobCommand()}\`. ${NO_WORSE_METHOD}`;
}

export function decide(_subject: unknown, ctx: KitContext & ScopeKillPorts) {
	const said = killNotice(ctx.key, ctx);
	return said ? { context: said } : null;
}

export const field = ["command", "file_path", "notebook_path", "url", "query"];
export const noun = "scope kill notice";
