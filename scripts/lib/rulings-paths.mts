import path from "node:path";
import { repoRoot } from "./git.js";
import { hostRoot } from "./host-root.js";
import { markersDir } from "./marker-root.js";

const OWED_PREFIX = ".ruling-owed-";
const MINTED_FILE = "rulings-minted.json";
export const REGISTER_REL = ".claude/rulings/register.jsonl";
export const KEYS_REL = ".claude/rulings/keys.json";
export const PAID_REL = ".claude/rulings/paid.jsonl";
export const RETIRED_REL = ".claude/rulings/retired.json";
export const ANCHORS_REL = ".claude/rulings/anchors.jsonl"; // ruling:R8211-1
export const DELEGATED_REL = ".claude/rulings/delegated.jsonl"; // ruling:R8364-1
// workflow-core#7822
export const ID_SOURCE = String.raw`R[1-9]\d*(?:-[1-9]\d*)?`;
export const CITED_ID_SOURCE = String.raw`(?<![\w-])${ID_SOURCE}(?![\w-])`;
export const ID = new RegExp(`^${ID_SOURCE}$`);
export const ID_FORM = "R<ticket>-<k> or R<n>";
export const mintPrefix = (issue: number) => `R${issue}-`;
export const mintedId = (issue: number, k: number) =>
	`${mintPrefix(issue)}${k}`;
const MINTED_ID = /^R([1-9]\d*)-([1-9]\d*)$/;
export function parseMintedId(id: string): { issue: string; k: number } | null {
	const m = MINTED_ID.exec(id);
	return m?.[1] && m[2] ? { issue: m[1], k: Number(m[2]) } : null;
}
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

function owedStore(root?: string): string {
	const host = root ?? hostRoot();
	return markersDir(repoRoot(host) ?? host);
}

export const owedFile = (sessionId: string, root?: string): string =>
	path.join(owedStore(root), `${OWED_PREFIX}${sessionId}`);

export const mintedFile = (root?: string): string =>
	path.join(owedStore(root), MINTED_FILE);

export const STATEMENT_HINT =
	"<his intent, as a short rule an agent can act on>";
