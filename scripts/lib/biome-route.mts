import type { Decision } from "./guard-entry.js";
import { denyText, type Echoed, fallbackDeny } from "./guard-verdict.js";
import type { KitContext } from "./kit-context.js";
import { chargeMb } from "./launch-charge.js";
import { parseCommand, unmask, walkCommands } from "./shell-parse.js";
import { decodedWords, literal, runText } from "./shell-words.js";

const SCANNING = new Set(["check", "lint", "ci"]);

const NPX_VALUE_FLAGS = new Set(["-p", "--package", "-c", "--call"]);

const NPX_TARGETS = /^(@biomejs\/biome|biome)(@\S*)?$/;

const REASON = `This runs Biome outside \`scripts/biome-run.mts\`: @CMD@\n\nIts \`check\`, \`lint\` and \`ci\` scan the whole project whatever paths they are given, drawing ~${chargeMb({ kind: "biome" })} MB, so the route waits for that memory first (workflow-core#7313). Run:\n\n`;

const isBiomeWord = (word: string) =>
	word === "biome" || word.endsWith("/biome");

function npxTarget(words: string[]) {
	for (let i = 0; i < words.length; ) {
		const w = words[i];
		if (w === undefined || !w.startsWith("-")) return i;
		i += NPX_VALUE_FLAGS.has(w) ? 2 : 1;
	}
	return -1;
}

function biomeArgs(words: string[], spans: string[]): string[] | null {
	const text = decodedWords(words, spans);
	const [head] = text;
	if (head === undefined) return null;
	if (isBiomeWord(head)) return words.slice(1);
	if (head !== "npx" && !head.endsWith("/npx")) return null;
	const at = npxTarget(text.slice(1));
	const target = at < 0 ? undefined : text[at + 1];
	return target !== undefined && NPX_TARGETS.test(target)
		? words.slice(at + 2)
		: null;
}

function scanningArgs(words: string[], spans: string[]): string[] | null {
	const args = biomeArgs(words, spans);
	const sub = args?.[0];
	return sub !== undefined && SCANNING.has(literal(sub, spans).text)
		? args
		: null;
}

export function decide(command: string, ctx: KitContext): Decision | null {
	if (!command.includes("biome")) return null;
	const parsed = parseCommand(command, ctx.vars);
	const hits: { echoed: Echoed; args: string[] }[] = [];
	const fell = walkCommands(
		parsed,
		(cmd) => {
			for (const run of cmd.runs()) {
				const args = scanningArgs(run.words, cmd.spans);
				if (args !== null)
					hits.push({
						echoed: { segment: runText(run, cmd.segment), spans: cmd.spans },
						args,
					});
			}
		},
		{
			...ctx,
			judged: (cmd) =>
				cmd.runs().some((run) => scanningArgs(run.words, cmd.spans) !== null),
		},
	);
	if (fell !== null) return fallbackDeny(ctx, fell);
	const [hit] = hits;
	if (hit === undefined) return null;
	const routed = `node ${ctx.scriptPath("biome-run.mts")} ${unmask(hit.args.join(" "), hit.echoed.spans)}`;
	return { deny: denyText(ctx, hit.echoed, `${REASON}  ${routed}`) };
}

export const field = "command";
export const noun = "command";
