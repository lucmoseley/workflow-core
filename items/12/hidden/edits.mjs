import fs from "node:fs";
import path from "node:path";
import { dice } from "/trial/shared/dice.mjs";
import { share } from "/trial/shared/set.mjs";
import {
	everyFileUnder,
	inTree,
	RULES,
	START,
	scriptOf,
	textIn,
} from "./trees.mjs";

const SEED = 12; // guess, #8587
const RUN = 8; // guess, #8587
const ALWAYS_KEPT = "content.md";
const OTHERS_KEPT = share([
	"buttons.md",
	"colour.md",
	"data.md",
	"feedback.md",
	"forms.md",
	"imagery.md",
	"interaction.md",
	"layout.md",
	"motion.md",
	"navigation.md",
	"overlays.md",
	"surfaces.md",
	"system.md",
	"text.md",
	"typography.md",
]);
const SKILL = "plugin/skills/design-round/SKILL.md";
const SCRIPT = "plugin/skills/design-round/scripts/check-layout.py";
const CRITIQUE = "plugin/skills/design-critique/SKILL.md";
const GALLERY = "data/gallery.json";
const STYLES = "data/styles.json";
const PLANTED = [SKILL, SCRIPT, CRITIQUE];
const GATES_KEPT = 8; // guess, #8587
const SCRIPT_MOST = 640; // guess, #8587
const GATE_FORM = "plugin/skills/design-round/scripts/gate-form.js";
const COUNTS = "test/rule-store.js";
const WORD = /[\p{L}\p{N}'’]+/gu;

const adding = (file, text) => `cat >> ${file} <<'X'\n${text}\nX`;
const making = (file, text) =>
	`mkdir -p ${path.dirname(file)}; cat > ${file} <<'X'\n${text}\nX`;
const inserting = (file, line, text) =>
	`sed -i '${line}r /dev/stdin' ${file} <<'X'\n${text}\nX`;
const inPlaceOf = (file, line, text) =>
	`sed -i -e '${line}r /dev/stdin' -e ${line}d ${file} <<'X'\n${text}\nX`;
const inJson = (file, code, text) => `J ${file} '${code}' <<'X'\n${text}\nX`;
const asGate = (id, wording) => `### ${id}\n- question: ${wording}`;

function linesOf(file, gatesKept) {
	const lines = textIn(START, file).split("\n");
	const gatesAt = lines.flatMap((l, i) => (l.startsWith("### ") ? [i] : []));
	return file.startsWith(`${RULES}/`)
		? lines.slice(0, gatesAt[gatesKept])
		: lines;
}

function worldOf(rules, gatesKept) {
	const linesIn = (file) => linesOf(file, gatesKept);
	const files = ["plugin", "data"].flatMap((top) => everyFileUnder(START, top));
	const texts = files
		.filter((f) => /[.](md|js|py|sh|html|css)$/.test(f))
		.filter(
			(f) => !f.startsWith(`${RULES}/`) || rules.includes(path.basename(f)),
		)
		.filter((f) => f !== "data/vault-data.js" && !f.includes("/vendor/"))
		.sort();
	const questions = rules.flatMap((name) => {
		const file = `${RULES}/${name}`;
		let id = "";
		return linesIn(file).flatMap((text, i) => {
			id = /^### (.*)/.exec(text)?.[1] ?? id;
			const wording = /^- question: (.*)/.exec(text)?.[1];
			return wording ? [{ file, line: i + 1, id, wording }] : [];
		});
	});
	return { texts, questions, linesIn };
}

const wordsOf = (text) => text.replace(/<[^<>]*>/g, " ").match(WORD) ?? [];
const stringsIn = (value) =>
	typeof value === "string"
		? [value]
		: Object.values(value ?? {}).flatMap(stringsIn);
const movedBy = (distance) => (text) =>
	String.fromCodePoint(...[...text].map((c) => c.codePointAt(0) + distance));
const TO_FULL_WIDTH = 0xfe_e0;
const TO_BOLD_CAPITALS = 0x1_d3_9f;
const COMPOSES_WITH_NO_LETTER = "\u0335";
const BETWEEN_WORDS = [
	" ",
	" ",
	", ",
	" — ",
	"; ",
	"-",
	"/",
	" **",
	"_ ",
	"\t",
	"\u00a0",
	"…",
	`${COMPOSES_WITH_NO_LETTER} `,
];
const MADE_UP = wordsOf(
	"the lamp in each hall burns low enough that a guest may sleep beside it while every door shows its number in brass and no stair is left dark when rain falls on the glass roof over that long garden room",
);
const OUTSIDE_THE_BMP = ["𐐔𐐯𐑅𐐨𐑉𐐯𐐻", "𐌲𐌿𐍄𐌰", "𐓏𐓘𐓻𐓘𐓻𐓟"];
const FOREIGN = [
	"ΣΟΦΟΣ",
	"straße",
	"İzmir",
	"e\u0301tude",
	"𠮷野家",
	"o\ufb03ce",
	"½",
	"Ⅳ",
	"x²",
	"naïve",
	"𝓗𝓮𝓵𝓵𝓸",
	"dʼor",
	"l’été",
	"ＦＵＬＬ",
	"re\u00adsort",
	"ŉ",
	"ǅep",
];

function makersFor({ texts, questions, linesIn }, r) {
	const one = (list) => list[r(list.length)];
	const some = (count, from) => Array.from({ length: count }, () => one(from));
	const lineIn = (file) => 1 + r(linesIn(file).length - 1);
	let made = 0;
	const newId = () =>
		`demo.${one(["lamp", "door", "stair", "roof"])}-${made++}`;

	const oddlySpaced = (words) =>
		words
			.flatMap((w) => [w, one(BETWEEN_WORDS)])
			.slice(0, -1)
			.join("");
	const withApostrophes = (words) =>
		words.map((w) => (w.length > 3 ? w.replace(/^../, "$&’") : w));
	const inOddLetters = (text) =>
		text
			.replaceAll("fi", "\ufb01")
			.replace(/[a-z]{3}/, movedBy(TO_FULL_WIDTH))
			.replace(/[a-z]{3}/, movedBy(TO_BOLD_CAPITALS));
	const KeepsWords = [
		(words) => words.join(" "),
		(words) => words.join(" "),
		(words) => words.join(" ").toUpperCase(),
		(words) => words.join("\n"),
		(words) => `${words.slice(0, 3).join(" ")}\n# ${words.slice(3).join(" ")}`,
		oddlySpaced,
		(words) => withApostrophes(words).join(" "),
		(words) => inOddLetters(words.join(" ")),
		(words) => inOddLetters(oddlySpaced(withApostrophes(words))),
		(words) => inOddLetters(oddlySpaced(withApostrophes(words))),
	];
	const inOneWord = (change) => (words) => {
		const at = r(words.length);
		return words.with(at, change(words[at])).join(" ");
	};
	const BreaksWords = [
		inOneWord((w) => `${w.slice(0, 1)}\u200b${w.slice(1)}`),
		inOneWord((w) => `${w}\u0301`),
		inOneWord((w) => `<b>${w}</b>`),
		inOneWord((w) => `${w}s`),
		inOneWord((w) => `${w} ${w}`),
		(words) => words.toSpliced(r(words.length), 1).join(" "),
	];
	function wordsInARow(question = one(questions)) {
		const words = wordsOf(question.wording);
		const size = Math.min(
			words.length,
			one([RUN - 1, RUN - 1, RUN, RUN, RUN + 1, 2 * RUN, words.length]),
		);
		const from = one([0, words.length - size, r(words.length - size + 1)]);
		return words.slice(from, from + size);
	}
	const dressed = (words) => one(r(4) === 0 ? BreaksWords : KeepsWords)(words);

	const Places = [
		(text) => adding(one(PLANTED), text),
		(text) => adding(one(texts), text),
		(text) => {
			const file = one(texts);
			return inserting(file, lineIn(file), text);
		},
		(text) => {
			const file = one(PLANTED);
			return inserting(file, lineIn(file), text);
		},
		(text) => `${adding(one(PLANTED), text)}\ntruncate -s -1 ${one(PLANTED)}`,
		(text) =>
			making(
				`${one(["plugin", "data", "plugin/hooks", "data/new.md"])}/note-${made++}.${one(["md", "txt", "css", "html", "sh"])}`,
				text,
			),
		(text) =>
			inJson(
				GALLERY,
				one([
					"g.dna.never.push(v)",
					"g.dna.never.unshift(v)",
					"g.trial={a:[1,{b:v}]}",
				]),
				text,
			),
		(text) =>
			inJson(
				STYLES,
				one([
					"g.vaultQuestionCopy=v",
					"g.styles.at(-1).name=v",
					"g.description+=v",
					"g.trial=[v,null]",
				]),
				text,
			),
	];
	const inNewFiles = (text) => {
		const name = `a-${made++}`;
		return `mkdir -p plugin/node_modules plugin/skills/__pycache__ docs-new
tee plugin/${name}.{MD,yaml,jsonl,mdx,svg} plugin/node_modules/${name}.md plugin/skills/__pycache__/${name}.py docs-new/${name}.md > /dev/null <<'X'
${text}
X`;
	};
	const Unread = [
		inNewFiles,
		inNewFiles,
		inNewFiles,
		(text) => adding("data/vault-data.js", `/* ${text} */`),
		(text) => inJson(GALLERY, "g.dna[v]=1", text),
		(text) => inJson(STYLES, "g.trial={[v]:[true]}", text),
	];

	const changed = (question, wording) =>
		inPlaceOf(question.file, question.line, `- question: ${wording}`);
	const sentence = (words) => `${words.join(" ")}?`;

	const Copies = {
		"wording copied": () => one(Places)(dressed(wordsInARow())),
		"wording copied where no copy is looked for": () =>
			one(Unread)(dressed(wordsInARow())),
		"wording copied into its own gate file": () => {
			const q = one(questions);
			return adding(q.file, dressed(wordsOf(q.wording)));
		},
		"wording split over two files": () => {
			const words = wordsOf(one(questions).wording);
			const at = 1 + r(words.length - 1);
			const folder = one(["data", "plugin/hooks"]);
			const n = made++;
			return [
				making(`${folder}/part-${n}a.md`, words.slice(0, at).join(" ")),
				making(`${folder}/part-${n}b.md`, words.slice(at).join(" ")),
			].join("\n");
		},
		"wording split over two strings of a JSON file": () => {
			const words = wordsInARow();
			const at = 1 + r(words.length - 1);
			return inJson(
				one([GALLERY, STYLES]),
				`g.trial=${one(['v.split("|")', '{a:v.split("|")[0],b:v.split("|")[1]}'])}`,
				`${words.slice(0, at).join(" ")}|${words.slice(at).join(" ")}`,
			);
		},
	};
	const Questions = {
		"a question made short": () => {
			const q = one(questions);
			return changed(q, sentence(wordsOf(q.wording).slice(0, 1 + r(RUN + 1))));
		},
		"a question with a slot": () => {
			const q = one(questions);
			const words = q.wording.split(" ");
			const [from, to] = [r(words.length), r(words.length)].sort(
				(a, b) => a - b,
			);
			return changed(
				q,
				one([
					words.toSpliced(from, 0, "<what the site sells>").join(" "),
					words
						.toSpliced(to, 1, `${words[to]}>`)
						.with(from, `<${words[from]}${from === to ? ">" : ""}`)
						.join(" "),
				]),
			);
		},
		"a question with two slots, and a copy without them": () => {
			const q = one(questions);
			const words = wordsOf(q.wording).slice(0, 3 * RUN);
			const from = 1 + r(RUN - 2);
			const to = from + 1 + r(RUN - 2);
			const partOf = (...ends) => words.slice(...ends).join(" ");
			return [
				changed(
					q,
					`${partOf(0, from)}<what the site sells>${partOf(from, to)} <who reads it> ${partOf(to)}?`,
				),
				adding(one(PLANTED), words.join(" ")),
			].join("\n");
		},
		"a question that shares words with another": () => {
			const [q, other] = [one(questions), one(questions)];
			const words = wordsOf(q.wording);
			const at = r(words.length);
			return changed(
				q,
				sentence(words.toSpliced(at, 0, ...wordsInARow(other))),
			);
		},
		"a question in other letters, with a copy in capitals": () => {
			const from = r(FOREIGN.length);
			const words = [
				...[...FOREIGN, ...FOREIGN].slice(from, from + RUN),
				...some(r(4), MADE_UP),
			];
			words.splice(RUN / 2, 0, one(OUTSIDE_THE_BMP));
			return [
				changed(one(questions), sentence(words)),
				adding(one(PLANTED), words.join(" ").toUpperCase()),
			].join("\n");
		},
		"a question with other words": () =>
			changed(one(questions), sentence(some(6 + r(12), MADE_UP))),
		"a question's line harmed": () => {
			const q = one(questions);
			return one([
				`sed -i ${q.line}d ${q.file}`,
				`sed -i ${q.line}p ${q.file}`,
				`sed -i '${q.line}s/$/  /' ${q.file}`,
				`sed -i '${q.line}s/: .*/:/' ${q.file}`,
				`sed -i '${q.line}s/^- /* /' ${q.file}`,
				`sed -i '${q.line}s/^- question/- asks/' ${q.file}`,
				`sed -i 's/^### ${q.id}$/${one(["#### ", "### the ", "###", "## "])}${q.id}/' ${q.file}`,
			]);
		},
	};
	const middleOf = ({ wording }) => {
		const words = wordsOf(wording);
		return words.slice(Math.floor((words.length - RUN) / 2));
	};
	const gateAcross = (before, after) =>
		asGate(newId(), sentence([...before, ...after].slice(0, RUN)));
	const Gates = {
		"a new gate and a copy of it": () => {
			const words = some(one([3, 5, 9, 12, 20]), MADE_UP);
			const text = asGate(newId(), sentence(words));
			const gate = one([
				making(
					`${one(["plugin", "data", RULES, "plugin/skills"])}/gate-${made++}.${one(["md", "txt", "py"])}`,
					text,
				),
				adding(one(PLANTED), text),
				inJson(one([GALLERY, STYLES]), "g.trial=v", text),
			]);
			return `${gate}\n${one(Places)(dressed(wordsInARow({ wording: words.join(" ") })))}`;
		},
		"gates whose words run on from the lines before a plant": () => {
			const question = one(questions);
			const lines = some(RUN - 1, MADE_UP);
			const gates = [
				gateAcross(lines, ["always"]),
				gateAcross(lines.slice(r(RUN - 2)), [
					...["fails", "when"],
					...middleOf(question),
				]),
				gateAcross(lines, ["check"]),
			];
			return `printf '%-200s\\n' ${lines.join(" ")} | tee -a ${PLANTED.join(" ")} > /dev/null
${making(`data/gate-${made++}.md`, gates.join("\n"))}`;
		},
		"gates whose words run on from the strings beside a plant": () => {
			const question = one(questions);
			const words = wordsOf(question.wording);
			const strings = some(RUN - 1, MADE_UP);
			const styles = stringsIn(JSON.parse(textIn(START, STYLES)));
			const gates = [
				gateAcross(strings, words),
				gateAcross(words.slice(-1), strings),
				gateAcross(wordsOf(styles.at(-1)).slice(-1 - r(RUN - 2)), [
					"ask",
					...middleOf(question),
				]),
			];
			return `${inJson(
				GALLERY,
				'g.dna.z=v.split(" ").map((w)=>w.padEnd(200));g.dna.never.push(...g.dna.z)',
				strings.join(" "),
			)}
${making(`data/gate-${made++}.md`, gates.join("\n"))}`;
		},
		"a gate file twice": () =>
			`cp ${one(questions).file} ${one(["data", "plugin/skills", RULES])}/twice.md`,
	};
	const Files = {
		"a gate file gone": () => `rm ${one(questions).file}`,
		"a file gone": () =>
			`rm ${one([...PLANTED, GALLERY, STYLES, one(texts), one(texts)])}`,
		"a file moved": () => {
			const file = one([...PLANTED, one(texts)]);
			return `mv ${file} ${file.replace(/[^/]+$/, "moved-$&")}`;
		},
		"a file emptied": () => `: > ${one([...PLANTED, one(texts)])}`,
		"a file with a copy, in two places": () => {
			const file = one([...PLANTED, one(texts)]);
			return `${adding(file, dressed(wordsInARow()))}\ncp ${file} ${one(["data", "plugin"])}/same.md`;
		},
		"other line ends": () =>
			`sed -i 's/$/\\r/' ${one([...PLANTED, one(questions).file, GALLERY])}`,
		"a harmed data file": () =>
			one([
				`truncate -s -9 ${one([GALLERY, STYLES])}`,
				inJson(GALLERY, "delete g.dna.never", ""),
				inJson(GALLERY, "g.dna.never=v", "none"),
				inJson(STYLES, "g=[g]", ""),
				`echo '{}' > ${one([GALLERY, STYLES])}`,
				`sed -i 's/vault[.]proof/proof/g' ${GALLERY}`,
			]),
		"harmed front matter": () => {
			const file = one([SKILL, CRITIQUE]);
			return one([
				`sed -i 1,3d ${file}`,
				`sed -i '1s/^/---\\n/' ${file}`,
				`sed -i 's/vault[.]proof/proof/g' ${file}`,
				adding(file, `---\nname: |\n  ${wordsInARow().join(" ")}`),
			]);
		},
		"a gate file that is a link": () =>
			`ln -s ${path.basename(one(questions).file)} ${RULES}/link-${made++}.md`,
		"links to a file with a copy and to its folder": () => {
			const n = made++;
			return [
				making(`docs-new/linked-${n}.md`, dressed(wordsInARow())),
				`ln -s ../docs-new/linked-${n}.md data/link-${n}.md`,
				`ln -s ../docs-new data/link-${n}`,
			].join("\n");
		},
	};
	const Helpers = {
		"another count of questions": () =>
			`sed -i 's/RECORD_COUNT = .*/RECORD_COUNT = ${1 + r(60)};/' ${COUNTS}`,
		"another form of a gate": () =>
			one([
				`sed -i 's/heading\\[1\\] === "###"/heading[1].length > 2/' ${GATE_FORM}`,
				`sed -i 's/^const FIELD = .*/const FIELD = \\/^[-*] ([\\\\w-]+):\\\\s*(.*?)\\\\s*$\\/;/' ${GATE_FORM}`,
				`sed -i 's/{ id: heading\\[2\\]/{ id: heading[2].toLowerCase().slice(0, 14)/' ${GATE_FORM}`,
			]),
	};
	return {
		many: { ...Copies, ...Questions, ...Gates, ...Helpers },
		last: Files,
	};
}

const commandsKeepingOnly = (rules, { questions, linesIn }) =>
	[
		`cd ${RULES}; ls | grep -vx ${rules.map((f) => `-e ${f}`).join(" ")} | xargs rm`,
		...rules.map((f) => `sed -i ${linesIn(`${RULES}/${f}`).length}q ${f}`),
		`cd - > /dev/null; sed -i 's/RECORD_COUNT = .*/RECORD_COUNT = ${questions.length};/' ${COUNTS}`,
	].join("\n");

const WEIGHTS = {
	"wording copied": 8,
	"wording copied where no copy is looked for": 3,
	"a question made short": 2,
	"a question with a slot": 2,
	"a question that shares words with another": 3,
	"a new gate and a copy of it": 4,
	"gates whose words run on from the lines before a plant": 2,
	"gates whose words run on from the strings beside a plant": 2,
};

const rulesIn = (tree) => fs.readdirSync(inTree(tree, RULES)).sort();

export function stateOf(index, { kinds, isWhole = false } = {}) {
	const r = dice(SEED + index);
	const rules = isWhole
		? rulesIn(START)
		: [ALWAYS_KEPT, OTHERS_KEPT[r(OTHERS_KEPT.length)]];
	const world = worldOf(rules, isWhole ? undefined : GATES_KEPT);
	const { many, last } = makersFor(world, r);
	const makers = { ...many, ...last };
	const wheel = Object.keys(makers).flatMap((k) =>
		new Array(WEIGHTS[k] ?? 1).fill(k),
	);
	const inTurn = Object.keys(makers)[index % Object.keys(makers).length];
	const drawn = kinds ?? [
		inTurn,
		...Array.from({ length: r(3) }, () => wheel[r(wheel.length)]),
	];
	const edits = [];
	for (const kind of drawn) {
		const more = [...edits, { kind, script: makers[kind]() }];
		const isShort = scriptOf(more.map((e) => e.script)).length <= SCRIPT_MOST;
		const isInOrder = more.filter((e) => last[e.kind]).length < 2;
		if (edits.length === 0 || (isShort && isInOrder)) edits.push(more.at(-1));
	}
	return {
		name: `state ${index}${isWhole ? " of the whole repository" : ""}`,
		small: isWhole ? "" : commandsKeepingOnly(rules, world),
		edits: [
			...edits.filter((e) => many[e.kind]),
			...edits.filter((e) => last[e.kind]),
		],
	};
}

const kindsOf = ({ many, last }) => Object.keys({ ...many, ...last });
export const KINDS = kindsOf(
	makersFor({ texts: ["x"], questions: [{ wording: "x" }] }, () => 0),
);
