import path from "node:path";
import { repoRoot } from "./git.js";
import { hostRoot } from "./host-root.js";
import { markersDir } from "./marker-root.js";

const OWED_PREFIX = ".ruling-owed-";
const MINTED_FILE = "rulings-minted.json";
export const REGISTER_REL = ".claude/rulings/register.jsonl";
export const KEYS_REL = ".claude/rulings/keys.json";
export const PAID_REL = ".claude/rulings/paid.jsonl";
// #7822
export const ID_SOURCE = String.raw`R[1-9]\d*(?:-[1-9]\d*)?`;
export const ID = new RegExp(`^${ID_SOURCE}$`);
export const ID_FORM = "R<ticket>-<k> or R<n>";
export const mintPrefix = (issue: number) => `R${issue}-`;
export const mintedId = (issue: number, k: number) =>
	`${mintPrefix(issue)}${k}`;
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

export const WORDS_RULE =
	"--words names whose value the statement records, never the round's shape: founder-words where his own words in the source give it, a value he asked for that a round then priced included; founder-prose where his prose outside a round's options gives it; accepted-option only where the value is the option's alone, in none of his words. A ruling joining his value to an accepted option is two entries, one per kind.";
