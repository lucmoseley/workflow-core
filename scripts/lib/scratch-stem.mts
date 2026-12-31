import crypto from "node:crypto";
import { reviewSuffix } from "./review-suffix.js";

// guess (workflow-core#7432): 16^6 tags make a clash between two of one session's stems 1 in ~16.8 million
const TAG_LENGTH = 6;
const TAG_RE = new RegExp(`^-[0-9a-f]{${TAG_LENGTH}}$`);

export function scratchStem(
	session: string,
	tag = crypto.randomBytes(TAG_LENGTH / 2).toString("hex"),
): string | null {
	if (!session) return null;
	return `${reviewSuffix(session).slice(1)}-${tag}`;
}

export const agentStem = (session: string, agentId: string): string | null =>
	agentId
		? scratchStem(
				session,
				crypto
					.createHash("sha256")
					.update(agentId)
					.digest("hex")
					.slice(0, TAG_LENGTH),
			)
		: null;

export function hasStemEnding(
	name: string,
	session: string,
	agent: string | null,
): boolean {
	if (agent) return name.endsWith(`-${agentStem(session, agent)}`);
	const suffix = reviewSuffix(session);
	if (name.endsWith(suffix)) return true;
	const at = name.lastIndexOf(suffix);
	return at > 0 && TAG_RE.test(name.slice(at + suffix.length));
}
