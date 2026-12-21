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

// The census rows a measured guard and its anchors file make (#1876).
export const guardRel = "scripts/guard-one.sh";
export const writeGuard = (body: string) => {
	fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
	fs.writeFileSync(path.join(sb.repo, guardRel), body);
};
export const writeAnchors = (root = sb.repo) =>
	fs.writeFileSync(
		path.join(root, "scripts/instruction-surface-anchors.json"),
		JSON.stringify({
			guards: {
				[guardRel]: {
					digest: digestAt(readSnapshot(root, "HEAD"), guardRel),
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
export const anchorsRel = "scripts/instruction-surface-anchors.json";

// The payload-replay repos and their rows (#7477).
export const jsGuard = "scripts/guard-words.js";
export const words = "scripts/lib/words.json";
export const write = (rel: string, body: string, root = sb.repo) => {
	fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
	fs.writeFileSync(path.join(root, rel), body);
};
const printsWord = [
	"node",
	"-e",
	'process.stdout.write(require("./scripts/lib/words.json").word)',
];
export const writeRow = (
	verdict: string,
	root: string,
	argv: string[] | null = printsWord,
) =>
	write(
		anchorsRel,
		JSON.stringify({
			guards: {
				[jsGuard]: {
					digest: digestAt(readSnapshot(root, "HEAD"), jsGuard),
					verdict,
					...(argv && { payloads: [{ name: "word", argv, stdin: "" }] }),
				},
			},
		}),
		root,
	);
export const wordsGuard =
	'const { word } = require("./lib/words.json");\nprocess.stdout.write(word);\n';
export const core = "scripts/lib/says.js";
const say = "scripts/lib/say.js";
export const saying = (expr: string) =>
	`const { word } = require("./words.json");\nmodule.exports = { say: () => ${expr} };\n`;
export const printing = (expr: string) =>
	`const { say } = require("./say.js");\nprocess.stdout.write(${expr});\n`;
export const printer = "scripts/print-word.js";
const dying = "scripts/die.js";
export const steady = "scripts/guard-steady.js";
const seeded = (repo: string, files: Record<string, string>) => {
	identityRepoTemplate(repo);
	writeConfig(repo);
	for (const [rel, body] of Object.entries(files)) write(rel, body, repo);
	commitAll({ repo }, "seed");
};
const buildFaultingRow = (snap: ReturnType<typeof readSnapshot>) => ({
	digest: digestAt(snap, jsGuard),
	verdict: "v",
	payloads: {},
});
export const repos = defineTemplate({
	words: (repo) => {
		seeded(repo, {
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one", "unread": 1 }\n',
		});
		writeRow("prints one", repo);
		commitAll({ repo }, "anchor");
	},
	ownWords: (repo) => {
		seeded(repo, {
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one", "unread": 1 }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			anchorsRel,
			JSON.stringify({
				guards: {
					[jsGuard]: {
						digest: digestAt(snap, jsGuard),
						ownDigest: ownDigestAt(snap, jsGuard),
						verdict: "prints one",
						anchoredAt: snap.commit,
						payloads: [{ name: "word", argv: ["node", jsGuard], stdin: "" }],
					},
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	saidThroughLib: (repo) => {
		seeded(repo, {
			[core]: printing("say()"),
			[say]: saying("word"),
			[words]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			anchorsRel,
			JSON.stringify({
				guards: {
					[core]: {
						digest: digestAt(snap, core),
						ownDigest: ownDigestAt(snap, core),
						verdict: "prints one",
						anchoredAt: snap.commit,
						payloads: [{ name: "word", argv: ["node", core], stdin: "" }],
					},
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	unpaid: (repo) => {
		seeded(repo, {
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one", "unread": 1 }\n',
		});
		writeRow("prints one", repo, null);
		commitAll({ repo }, "anchor");
	},
	faultingReplay: (repo) => {
		seeded(repo, {
			[guardRel]: "#!/bin/sh\necho rule one\n",
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			anchorsRel,
			JSON.stringify({
				guards: {
					[guardRel]: { digest: digestAt(snap, guardRel), verdict: "v" },
					[jsGuard]: buildFaultingRow(snap),
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	faultBesideSteady: (repo) => {
		seeded(repo, {
			[steady]: 'process.stdout.write("steady");\n',
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one" }\n',
		});
		const snap = readSnapshot(repo, "HEAD");
		write(
			anchorsRel,
			JSON.stringify({
				guards: {
					[steady]: {
						digest: digestAt(snap, steady),
						verdict: "prints steady",
						anchoredAt: snap.commit,
						payloads: [{ name: "out", argv: ["node", steady], stdin: "" }],
					},
					[jsGuard]: buildFaultingRow(snap),
				},
			}),
			repo,
		);
		commitAll({ repo }, "anchor");
	},
	dying: (repo) => {
		seeded(repo, {
			[jsGuard]: wordsGuard,
			[words]: '{ "word": "one" }\n',
			[dying]: 'process.kill(process.pid, "SIGKILL");\n',
		});
		writeRow("prints one", repo, ["node", dying]);
		commitAll({ repo }, "anchor");
	},
	printer: (repo) => {
		seeded(repo, {
			[jsGuard]: 'process.stdout.write("guard");\n',
			[printer]: 'process.stdout.write("one");\n',
		});
		writeRow("prints one", repo, ["node", printer]);
		commitAll({ repo }, "anchor");
	},
});
export const anchoredWords = () => repos.instantiate(sb.repo, "words");
export const shadowLog = () =>
	path.join(stateDirFor(hostRoot(sb.repo)), "census-reworded-shadow.jsonl");
export const shadowRows = () => readJsonl(shadowLog())?.rows ?? [];
export const faultBesideSteady = () => {
	repos.instantiate(sb.repo, "faultBesideSteady");
	write(steady, 'process.stdout.write("st" + "eady");\n');
	write(words, '{ "word": "two" }\n');
	commitAll(sb, "Restate the steady guard and change the word (#534)");
};

// A close after the commits given, over a row another ticket left owed (#8297).
export const closeAfter = (
	commits: { rel?: string; body: string; message: string }[],
) => {
	setUp({ parentLabels: null });
	repos.instantiate(sb.repo, "saidThroughLib");
	for (const { rel = say, body, message } of commits) {
		write(rel, body);
		commitAll(sb, message);
	}
	return run([]);
};
export const silenced = { body: saying('""'), message: "Silence it (#77)" };
export const tidied = {
	body: saying('"".trim()'),
	message: "Tidy the library (#534)",
};
