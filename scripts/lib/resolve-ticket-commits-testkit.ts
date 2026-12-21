import fs from "node:fs";
import path from "node:path";
import { stateDirFor } from "./arbiter-core.js";
import { commitAll, gitRepo } from "./arbiter-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { hostRoot } from "./host-root.js";
import { readJsonl } from "./jsonl.js";
import { resolveTicketSandbox, writeConfig } from "./resolve-ticket-testkit.ts";

export const {
	digestAt,
	ownDigestAt,
	readSnapshot,
}: typeof import("./census-digest.js") = require("./census-digest.js");

export const { sb, setUp, run, untouched } = resolveTicketSandbox();

export const GUARD_REL = "scripts/guard-one.sh";
export const writeGuard = (body: string) => {
	fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
	fs.writeFileSync(path.join(sb.repo, GUARD_REL), body);
};
export const writeAnchors = (root = sb.repo) =>
	fs.writeFileSync(
		path.join(root, "scripts/instruction-surface-anchors.json"),
		JSON.stringify({
			guards: {
				[GUARD_REL]: {
					digest: digestAt(readSnapshot(root, "HEAD"), GUARD_REL),
					verdict: "v",
				},
			},
		}),
	);
export const anchored = () => {
	gitRepo(sb);
	writeGuard("#!/bin/sh\necho rule one\n");
	commitAll(sb, "seed");
	writeAnchors();
	commitAll(sb, "anchor");
};
export const ANCHORS_REL = "scripts/instruction-surface-anchors.json";

export const JS_GUARD = "scripts/guard-words.js";
export const WORDS = "scripts/lib/words.json";
export const write = (rel: string, body: string, root = sb.repo) => {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
};
const PRINTS_WORD = [
	"node",
	"-e",
	'process.stdout.write(require("./scripts/lib/words.json").word)',
];
export const writeRow = (
	verdict: string,
	root: string,
	argv: string[] | null = PRINTS_WORD,
) =>
	write(
		ANCHORS_REL,
		JSON.stringify({
			guards: {
				[JS_GUARD]: {
					digest: digestAt(readSnapshot(root, "HEAD"), JS_GUARD),
					verdict,
					...(argv && { payloads: [{ name: "word", argv, stdin: "" }] }),
				},
			},
		}),
		root,
	);
export const WORDS_GUARD =
	'const { word } = require("./lib/words.json");\nprocess.stdout.write(word);\n';
export const CORE = "scripts/lib/says.js";
const SAY = "scripts/lib/say.js";
export const saying = (expr: string) =>
	`const { word } = require("./words.json");\nmodule.exports = { say: () => ${expr} };\n`;
export const printing = (expr: string) =>
	`const { say } = require("./say.js");\nprocess.stdout.write(${expr});\n`;
export const PRINTER = "scripts/print-word.js";
const DYING = "scripts/die.js";
export const STEADY = "scripts/guard-steady.js";
const seeded = (repo: string, files: Record<string, string>) => {
	identityRepoTemplate(repo);
	writeConfig(repo);
	for (const [rel, body] of Object.entries(files)) write(rel, body, repo);
	commitAll({ repo }, "seed");
};
const buildFaultingRow = (snap: ReturnType<typeof readSnapshot>) => ({
	digest: digestAt(snap, JS_GUARD),
	verdict: "v",
	payloads: {},
});
export const repos = defineTemplate({
	words: (repo) => {
		seeded(repo, {
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one", "unread": 1 }\n',
		});
		writeRow("prints one", repo);
		commitAll({ repo }, "anchor");
	},
	ownWords: (repo) => {
		seeded(repo, {
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one", "unread": 1 }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			ANCHORS_REL,
			JSON.stringify({
				guards: {
					[JS_GUARD]: {
						digest: digestAt(snap, JS_GUARD),
						ownDigest: ownDigestAt(snap, JS_GUARD),
						verdict: "prints one",
						anchoredAt: snap.commit,
						payloads: [{ name: "word", argv: ["node", JS_GUARD], stdin: "" }],
					},
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	saidThroughLib: (repo) => {
		seeded(repo, {
			[CORE]: printing("say()"),
			[SAY]: saying("word"),
			[WORDS]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			ANCHORS_REL,
			JSON.stringify({
				guards: {
					[CORE]: {
						digest: digestAt(snap, CORE),
						ownDigest: ownDigestAt(snap, CORE),
						verdict: "prints one",
						anchoredAt: snap.commit,
						payloads: [{ name: "word", argv: ["node", CORE], stdin: "" }],
					},
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	unpaid: (repo) => {
		seeded(repo, {
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one", "unread": 1 }\n',
		});
		writeRow("prints one", repo, null);
		commitAll({ repo }, "anchor");
	},
	faultingReplay: (repo) => {
		seeded(repo, {
			[GUARD_REL]: "#!/bin/sh\necho rule one\n",
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			ANCHORS_REL,
			JSON.stringify({
				guards: {
					[GUARD_REL]: { digest: digestAt(snap, GUARD_REL), verdict: "v" },
					[JS_GUARD]: buildFaultingRow(snap),
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	faultBesideSteady: (repo) => {
		seeded(repo, {
			[STEADY]: 'process.stdout.write("steady");\n',
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			ANCHORS_REL,
			JSON.stringify({
				guards: {
					[STEADY]: {
						digest: digestAt(snap, STEADY),
						verdict: "prints steady",
						anchoredAt: snap.commit,
						payloads: [{ name: "out", argv: ["node", STEADY], stdin: "" }],
					},
					[JS_GUARD]: buildFaultingRow(snap),
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	dying: (repo) => {
		seeded(repo, {
			[JS_GUARD]: WORDS_GUARD,
			[WORDS]: '{ "word": "one" }\n',
			[DYING]: 'process.kill(process.pid, "SIGKILL");\n',
		});
		writeRow("prints one", repo, ["node", DYING]);
		commitAll({ repo }, "anchor");
	},
	printer: (repo) => {
		seeded(repo, {
			[JS_GUARD]: 'process.stdout.write("guard");\n',
			[PRINTER]: 'process.stdout.write("one");\n',
		});
		writeRow("prints one", repo, ["node", PRINTER]);
		commitAll({ repo }, "anchor");
	},
});
export const anchoredWords = () => repos.instantiate(sb.repo, "words");
export const shadowLog = () =>
	path.join(stateDirFor(hostRoot(sb.repo)), "census-reworded-shadow.jsonl");
export const readShadowRows = () => readJsonl(shadowLog())?.rows ?? [];
export const faultBesideSteady = () => {
	repos.instantiate(sb.repo, "faultBesideSteady");
	write(STEADY, 'process.stdout.write("st" + "eady");\n');
	write(WORDS, '{ "word": "two" }\n');
	commitAll(sb, "Restate the steady guard and change the word (#534)");
};

export const closeAfter = (
	commits: { rel?: string; body: string; message: string }[],
) => {
	setUp({ parentLabels: null });
	repos.instantiate(sb.repo, "saidThroughLib");
	for (const { rel = SAY, body, message } of commits) {
		write(rel, body);
		commitAll(sb, message);
	}
	return run([]);
};
export const SILENCED = { body: saying('""'), message: "Silence it (#77)" };
export const TIDIED = {
	body: saying('"".trim()'),
	message: "Tidy the library (#534)",
};
