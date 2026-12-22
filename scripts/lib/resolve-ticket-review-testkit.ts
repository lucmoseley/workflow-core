import { execFileSync } from "node:child_process";
import { expect } from "vitest";
import {
	COMMENT,
	DECISION,
	resolveTicketSandbox,
} from "./resolve-ticket-testkit.ts";

export const TIER_LINE =
	"**Review tier:** escalated — secret handling; not mission-critical.";
export const FINDINGS_HEAD =
	"**Review findings:** base aaaaaaa1, reviewed bbbbbbb2, landed ccccccc3";

export const closing = (record: string) =>
	`${COMMENT}**Door:** two-way — revert it.\n${record}\n`;

export function reviewRecordSandbox() {
	const sandbox = resolveTicketSandbox();
	const { sb, put, read, run, posted } = sandbox;
	const gitHere = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const onTicket = (...bodies: string[]) =>
		put(
			"comments.json",
			bodies.map((body) => ({
				user: { login: "me" },
				body,
				created_at: "2026-11-01T12:00:00Z",
			})),
		);
	const refused = (record: string, text: string) => {
		const before = posted();
		const r = run(DECISION, closing(record));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(text);
		expect(r.stderr).toContain("Nothing written.");
		expect(posted()).toBe(before);
		expect(JSON.parse(read("issue.json")).state).toBe("open");
	};
	const passes = (record: string) => {
		const r = run(DECISION, closing(record));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	};

	return { ...sandbox, gitHere, onTicket, refused, passes };
}
