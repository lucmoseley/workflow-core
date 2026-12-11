import path from "node:path";
import { hostRoot } from "./host-root.js";
import { markersDir } from "./marker-root.js";
import { repoRoot } from "./test-pass-marker.js";

const OWED_PREFIX = ".ruling-owed-";
export const REGISTER_REL = ".claude/rulings/register.jsonl";
export const KEYS_REL = ".claude/rulings/keys.json";
export const ID = /^R[1-9]\d*$/;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function owedStore(root?: string): string {
	const host = root ?? hostRoot();
	return markersDir(repoRoot(host) ?? host);
}

export const owedFile = (sessionId: string, root?: string): string =>
	path.join(owedStore(root), `${OWED_PREFIX}${sessionId}`);
