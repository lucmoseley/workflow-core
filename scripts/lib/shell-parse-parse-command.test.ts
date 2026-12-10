// @vitest-environment node

import { describe, expect, it } from "vitest";
import { escapeRe } from "./regex-group.mts";
import { braced } from "./shell-expansion-testkit.ts";
import {
	asWritten,
	backgroundPlaces,
	joinPlaces,
	operatorAfter,
	parseCommand,
	placeSegments,
	reemit,
	typedPlaces,
} from "./shell-parse.js";
import {
	FIRST_QUOTED,
	quotedWord,
	writtenSegments,
} from "./shell-parse-testkit.ts";
import {
	literal,
	literalPlaces,
	QUOTED,
	SCOPE_MARK,
	SENTINEL_BYTE,
} from "./shell-words.js";

describe("parseCommand — the escape shield's stand-ins (#5116)", () => {
	it("holds under a stand-in the text lacks, so a typed one comes back as typed (#5920)", () => {
		const held = "\ue000 \\\ue000 \\\ue001 \\& \\; x";
		const parsed = parseCommand(`${held}; y`, [], {});
		expect(parsed.segments).toEqual([
			`\ue000 ${[0, 1, 2, 3].map(quotedWord).join(" ")} x`,
			" y",
		]);
		expect(parsed.spans).toEqual(["\\\ue000", "\\\ue001", "\\&", "\\;"]);
		expect(parsed.segments.map((s) => asWritten(s, parsed.spans))).toEqual([
			held,
			" y",
		]);
	});
});

describe("parseCommand — a typed mark byte parses as typed (#5920)", () => {
	const Neutral = "\x06";
	const spanToken = new RegExp(
		`${escapeRe(QUOTED)}[0-9]+${SENTINEL_BYTE}`,
		"g",
	);
	const shapes = [
		(m: string) => `echo a${m}b${m}; gh y`,
		(m: string) => `echo \\${m} ${m}( gh y ) && gh z`,
		(m: string) => `echo "x${m}" ${m}a${m}c${m}; gh y | gh z`,
		(m: string) => `${m}a gh y\n${m}o gh z`,
		(m: string) => `echo 'open ${m}`,
	];
	it.each([
		["the span sentinel", "\x01"],
		["the scope mark", "\x02"],
		["the & hold", "\x03"],
		["the | hold", "\x04"],
		["the operator mark", "\x05"],
	])("reads %s as any other byte", (_name, mark) => {
		for (const shape of shapes) {
			const typed = parseCommand(shape(mark), [], {});
			const plain = parseCommand(shape(Neutral), [], {});
			expect(typed.masked.replace(spanToken, "")).not.toContain(mark);
			expect(typed.segments.map((s) => asWritten(s, typed.spans))).toEqual(
				plain.segments.map((s) =>
					asWritten(s, plain.spans).replaceAll(Neutral, mark),
				),
			);
			expect(typed.joins).toEqual(plain.joins);
			expect(asWritten(typed.masked, typed.spans)).toBe(shape(mark));
		}
	});
});

describe("parseCommand — arithmetic is one word, never operators or scopes (#6163)", () => {
	it("reads `$((…))` as an expansion inside its word", () => {
		const parsed = parseCommand("echo $(( a & b )); yes | head", [], {});
		expect(parsed.segments).toEqual([`echo ${FIRST_QUOTED}`, " yes ", " head"]);
		expect(parsed.joins).toEqual(["", "s", "p"]);
		expect(parsed.spans).toEqual(["$(( a & b ))"]);
	});

	it("reads a leading `((…))`, and a `for ((…;…;…))` head, as one arithmetic word", () => {
		expect(parseCommand("((1))", [], {}).segments).toEqual([FIRST_QUOTED]);
		const loop = parseCommand("for ((i=0;i<3;i++)); do :; done &", [], {});
		expect(loop.segments).toEqual([`for ${FIRST_QUOTED}`, " do :", " done "]);
		expect(loop.spans).toEqual(["((i=0;i<3;i++))"]);
		expect(
			typedPlaces(loop).map((p) => operatorAfter(loop.subject, p)?.op),
		).toEqual([";", ";", "&"]);
	});

	it("keeps a subshell that opens a command substitution, or nests, as scopes", () => {
		expect(parseCommand("((a); (b))", [], {}).spans).toEqual([]);
		const split = parseCommand("x $((a); b)", [], {});
		expect(split.spans).toEqual(["$((a); b)"]);
		expect(split.chains.get(0)?.segment).toBe(`x ${FIRST_QUOTED}`);
	});

	it("reads arithmetic that closes on a later line as one word (#6304)", () => {
		const parsed = parseCommand("echo $((1 +\n 2)); yes | head", [], {});
		expect(parsed.segments).toEqual([`echo ${FIRST_QUOTED}`, " yes ", " head"]);
		expect(parsed.spans).toEqual(["$((1 +\n 2))"]);
		expect(parseCommand("((i <\n 3)) && echo hi", [], {}).spans).toEqual([
			"((i <\n 3))",
		]);
		expect(parseCommand("echo $((x<<y\n)); ls", [], {}).segments).toEqual([
			`echo ${FIRST_QUOTED}`,
			" ls",
		]);
	});

	it("reads a later-line close on a lone `)` as scopes, as if arithmetic never opened (#6304)", () => {
		for (const [multi, flat] of [
			["((a);\n (b))", "((a); (b))"],
			["x $((a);\n b)", "x $((a); b)"],
			["((cd x; make)\n (cd y; git push))", "((cd x; make) (cd y; git push))"],
		]) {
			const words = (subject: string) =>
				parseCommand(subject, [], {})
					.segments.map((s) => s.trim())
					.filter(Boolean);
			expect(
				parseCommand(multi, [], {}).spans.map((span) => span.replace("\n", "")),
			).toEqual(flat.startsWith("x ") ? ["$((a); b)"] : []);
			expect(words(multi)).toEqual(words(flat));
		}
	});

	it("reads no comment inside arithmetic, so a `#` never swallows its close (#6304)", () => {
		for (const subject of [
			"echo $(( 1 #))\ntouch M",
			"(( 1 #))\ntouch M",
			"echo $((1 +\n 2 # x))\ntouch M",
		])
			expect(parseCommand(subject, [], {}).segments.at(-1)).toBe("touch M");
	});

	it("keeps arithmetic open across a later line that runs git (#6304)", () => {
		expect(
			parseCommand("x=$((a\n)) ; git push -f", [], {}).segments.map((s) =>
				s.trim(),
			),
		).toEqual([`x=${FIRST_QUOTED}`, "git push -f"]);
	});

	it("opens arithmetic on the `$` after an escaped one, never on the second of `$$`", () => {
		expect(parseCommand("echo \\$$(( a & b ))", [], {}).segments).toEqual([
			`echo ${FIRST_QUOTED}${quotedWord(1)}`,
		]);
		expect(parseCommand("echo $$((a&b))", [], {}).spans).toEqual([]);
	});

	it("lifts a command substitution inside arithmetic into its own segments", () => {
		const parsed = parseCommand("x=$(( `yes &` + 1 ))", [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
	});

	it("lifts a command substitution inside double-quoted arithmetic", () => {
		const parsed = parseCommand('echo "$(( $(yes &) ))"', [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
	});
});

describe("parseCommand — a parameter expansion is one word, never operators (#6172)", () => {
	const open = (body: string) => braced(body).slice(0, -1);

	it.each([
		braced("x//&/y"),
		braced("x//;/y"),
		braced("x//|/y"),
		braced("x:-a&b"),
		braced(`a:-${braced("b//&/c")}`),
		braced("x:-a b"),
		braced("x:-'}'&"),
		braced('x:-"}"&'),
	])("reads `echo %s` as one segment holding one span", (expansion) => {
		const parsed = parseCommand(`echo ${expansion}`, [], {});
		expect(parsed.segments).toEqual([`echo ${FIRST_QUOTED}`]);
		expect(parsed.spans).toEqual([expansion]);
		expect(asWritten(parsed.masked, parsed.spans)).toBe(`echo ${expansion}`);
	});

	it("leaves an expansion with no operator in it as plain word text", () => {
		const parsed = parseCommand(`echo ${braced("HOME")}/a; ls`, [], {});
		expect(parsed.segments).toEqual([`echo ${braced("HOME")}/a`, " ls"]);
		expect(parsed.spans).toEqual([]);
	});

	it("reads the operator after an expansion as an operator", () => {
		expect(
			parseCommand(`echo ${braced("x")} & npm run test &`, [], {}).segments,
		).toEqual([`echo ${braced("x")} `, " npm run test "]);
		const parsed = parseCommand(
			`echo ${braced("x//;/y")} & npm run test &`,
			[],
			{},
		);
		expect(parsed.segments).toEqual([
			`echo ${FIRST_QUOTED} `,
			" npm run test ",
		]);
		expect(
			typedPlaces(parsed).map((p) => operatorAfter(parsed.subject, p)?.op),
		).toEqual(["&", "&"]);
	});

	it("splits at an operator after an escaped `$` or a `$$`, and inside an unclosed expansion", () => {
		expect(parseCommand(`echo \\${braced("x;y")}`, [], {}).segments).toEqual([
			`echo ${FIRST_QUOTED}{x`,
			"y}",
		]);
		expect(parseCommand(`echo $${braced("x;y")}`, [], {}).segments).toEqual([
			`echo $${open("x")}`,
			"y}",
		]);
		expect(parseCommand(`echo ${open("x;y")}`, [], {}).segments).toEqual([
			`echo ${open("x")}`,
			"y",
		]);
	});

	it("opens an expansion on the `$` after an escaped one", () => {
		expect(parseCommand(`echo \\$${braced("x;y")}`, [], {}).segments).toEqual([
			`echo ${FIRST_QUOTED}${quotedWord(1)}`,
		]);
	});

	it("closes an expansion at its first `}`, a bare `{` opening no nesting", () => {
		expect(
			parseCommand(`echo ${braced("x:-{a")}; touch z; echo }`, [], {}).segments,
		).toEqual([`echo ${braced("x:-{a")}`, " touch z", " echo }"]);
	});

	it("lifts a command substitution inside an expansion into its own segments", () => {
		const parsed = parseCommand(`echo ${braced("x:-$(yes &)")} ok`, [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
		expect(parsed.segments.at(-1)).toBe(`echo ${FIRST_QUOTED} ok`);
	});
});

describe("parseCommand — an escaped operator stays in its word (#5113)", () => {
	it.each([
		["echo \\( \\) x", ["echo \\( \\) x"]],
		["echo a\\&b", ["echo a\\&b"]],
		["echo a\\|b", ["echo a\\|b"]],
		["find . -exec rm {} \\; ; gh y", ["find . -exec rm {} \\; ", " gh y"]],
		["echo \\>& gh y", ["echo \\>", " gh y"]],
		["echo \\>| gh y", ["echo \\>", " gh y"]],
		["echo \\<& gh y", ["echo \\<", " gh y"]],
		["echo >&2 x", ["echo >&2 x"]],
	])("splits %s at its unescaped operators alone", (command, segments) => {
		expect(writtenSegments(command)).toEqual(segments);
	});

	it("sets the conditional at the first unescaped ||", () => {
		expect(parseCommand("echo \\|| gh y || gh z", [], {}).conditional).toBe(2);
		expect(parseCommand("echo \\| gh y", [], {}).conditional).toBe(-1);
	});
});

describe("placeSegments — each segment's own place in the typed text (#5890)", () => {
	const placed = (command: string) => {
		const parsed = parseCommand(command, [], {});
		return placeSegments(parsed).map((place, i) =>
			place === null
				? null
				: {
						at: place.from,
						text: command.slice(place.from, place.to),
						typed: asWritten(parsed.segments[i] ?? "", parsed.spans),
						backtick: place.backtick,
					},
		);
	};

	it("places a segment after an earlier one holding its text", () => {
		const command = "echo timeout 5 npm test; timeout 5 npm test";
		expect(placed(command).filter((p) => p !== null)).toEqual([
			{
				at: 0,
				text: "echo timeout 5 npm test",
				typed: "echo timeout 5 npm test",
				backtick: null,
			},
			{
				at: 24,
				text: " timeout 5 npm test",
				typed: " timeout 5 npm test",
				backtick: null,
			},
		]);
	});

	it("leaves the backtick a trailing `$` spells outside the place, and marks it", () => {
		const [first] = placed("npm test -t `date`");
		expect(first).toEqual({
			at: 0,
			text: "npm test -t ",
			typed: "npm test -t $",
			backtick: "plain",
		});
	});

	it("steps past a comment, a heredoc body and a line continuation", () => {
		for (const command of [
			"echo x # npm test\nnpm test",
			"cat <<EOF\nnpm test\nEOF\nnpm test",
			"a \\\n&& npm test",
		]) {
			const last = placed(command).at(-1);
			expect(command.slice(last?.at).trim(), command).toBe("npm test");
		}
	});

	it("places a quoted substitution's segments inside their span", () => {
		const command = 'echo "npm test $(npm test)"';
		const parsed = parseCommand(command, [], {});
		const places = placeSegments(parsed);
		const inner = parsed.segments.indexOf("npm test");
		expect(parsed.lifted[inner]).toBe(true);
		expect(places[inner]?.from).toBe(command.lastIndexOf("npm test"));
	});

	it("places nothing past a segment the text does not hold", () => {
		const parsed = parseCommand("a; b; c", [], {});
		expect(placeSegments(parsed, "x; b; c")).toEqual([null, null, null]);
	});
});

describe("joining a command's places across substitutions (#6174)", () => {
	const substitutionKinds = () => {
		const chain = parseCommand("x $(a) y", [], {}).chains.get(0);
		if (!chain) throw new Error("no substitution chain in x $(a) y");
		return chain.kinds;
	};

	it.each(["a=(1 2)", "x=1 a=(1 2)", "a=(1) b=(2)"])(
		"reads back an array that ends the command as typed: %s (#6787)",
		(command) => {
			const parsed = parseCommand(command, [], {});
			const chain = parsed.chains.get(0);
			if (!chain) throw new Error(`no chain in ${command}`);
			const joined = joinPlaces(placeSegments(parsed), chain, command);
			expect(joined?.textAt.map((at) => command.charAt(at)).join("")).toBe(
				command,
			);
		},
	);

	it("joins a place of 300k typed characters without overflowing the stack", () => {
		const long = Array.from({ length: 300_000 }, (_, k) => k);
		const first = {
			from: 0,
			to: 300_001,
			backtick: "plain" as const,
			textAt: long,
			backtickClose: undefined,
		};
		const second = {
			from: 300_003,
			to: 300_004,
			backtick: "plain" as const,
			textAt: [9],
			backtickClose: undefined,
		};
		const joined = joinPlaces(
			[first, second],
			{
				head: 0,
				members: [0, 1],
				openEnd: false,
				end: 1,
				kinds: substitutionKinds(),
			},
			"",
		);
		expect(joined?.textAt.length).toBe(300_000 + 2 + 1);
		expect(joined?.textAt.slice(-3)).toEqual([300_001, 300_002, 9]);
	});

	it("keeps the last member's backtick bound (#6507)", () => {
		const first = {
			from: 0,
			to: 1,
			backtick: null,
			textAt: [0, 1],
			backtickClose: undefined,
		};
		const second = {
			from: 3,
			to: 4,
			backtick: null,
			textAt: [3, 4],
			backtickClose: 9,
		};
		const closed = joinPlaces(
			[first, second],
			{
				head: 0,
				members: [0, 1],
				openEnd: false,
				end: 1,
				kinds: substitutionKinds(),
			},
			"",
		);
		expect(closed?.backtickClose).toBe(9);
		const text = "`a $(b; c` d";
		const open = joinPlaces(
			[
				{
					from: 1,
					to: 4,
					backtick: null,
					textAt: [1, 2, 3],
					backtickClose: 8,
				},
			],
			{
				head: 0,
				members: [0],
				openEnd: true,
				end: 0,
				kinds: substitutionKinds(),
			},
			text,
		);
		expect(open).toMatchObject({ to: 8, backtickClose: 8 });
	});
});

describe("re-emitting the typed text with edits at parsed places (#6139)", () => {
	it("keeps every byte no edit covers, and refuses overlapping edits", () => {
		const text = "a  'b c'\\\n d";
		expect(reemit(text, [])).toBe(text);
		expect(reemit(text, [{ from: 0, to: 3, put: "" }])).toBe("'b c'\\\n d");
		expect(
			reemit(text, [
				{ from: 4, to: 5, put: "x" },
				{ from: 4, to: 5, put: "x" },
			]),
		).toBe("a  'x c'\\\n d");
		expect(
			reemit(text, [
				{ from: 0, to: 4, put: "" },
				{ from: 3, to: 5, put: "" },
			]),
		).toBeNull();
	});

	it("round-trips quoting, heredocs and substitutions byte for byte, editing only the parsed place", () => {
		for (const [text, amp] of [
			["cat <<'E' &\n$x & `y`\nE\n", "<<'E' "],
			['echo "$(a \\"&\\" b) &" &', '" '],
			["x=$'\\t&' \\\n  y &", "y "],
			["{ a; } 2>&1 | b &", "b "],
		] as const) {
			expect(reemit(text, []), text).toBe(text);
			const at = text.lastIndexOf(amp) + amp.length;
			expect(text.charAt(at), text).toBe("&");
			const [placed] = backgroundPlaces(
				parseCommand(text, [], {}),
				parseCommand(text, [], {}).segments.length - 1,
			);
			expect(placed?.from, text).toBe(at);
			const out = reemit(text, [{ from: at, to: at + 1, put: ";" }]);
			expect(out, text).toBe(`${text.slice(0, at)};${text.slice(at + 1)}`);
		}
	});

	it("places each decoded character of a word where it was typed", () => {
		for (const command of [
			"a\\&b",
			"'x y'z",
			'"a\\"b\\$c"d',
			"$'ab'",
			'x"$(echo "q")"y',
		]) {
			const { segments, spans } = parseCommand(command, [], {});
			const word = (segments.at(-1) ?? "").trim();
			const typed = asWritten(word, spans);
			const { text, places } = literalPlaces(word, spans);
			expect(text, command).toBe(literal(word, spans).text);
			expect(
				places.map((p) => (p ? typed.slice(p[0], p[1]).at(-1) : "?")).join(""),
				command,
			).toBe(text);
		}
		const ansi = parseCommand("$'a\\nb'", [], {});
		const word = (ansi.segments.at(-1) ?? "").trim();
		expect(literalPlaces(word, ansi.spans).places).toEqual([null, null, null]);
	});
});

describe("the `&` that backgrounds a command, read where it was typed (#6139)", () => {
	const ampsOf = (command: string, holding: string) => {
		const parsed = parseCommand(command, [], {});
		const at = parsed.segments.findIndex((s) => s.includes(holding));
		return backgroundPlaces(parsed, at).map((a) => command.slice(0, a.from));
	};

	it("pairs no case pattern's `)` with the subshell around it (#6386)", () => {
		for (const command of [
			"( case x in x) npm run test;; esac ) &",
			"( case x in (x) npm run test;; esac ) &",
			"( case x in x) (npm run test);; esac ) &",
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([
				command.slice(0, -1),
			]);
	});

	it("finds the `&` ending the command's own list, past pipes and && links", () => {
		for (const [command, before] of [
			["npm run test &", "npm run test "],
			["a && npm run test &", "a && npm run test "],
			["npm run test 2>&1 | tee x &", "npm run test 2>&1 | tee x "],
			["npm run test $(echo x) &", "npm run test $(echo x) "],
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([before]);
		for (const command of [
			"sleep 1 & npm run test",
			"npm run test -- --shard=$(( 1 & 1 ))",
			"npm run test; echo &",
			"npm run test 2>&1",
			"npm run test &>log",
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([]);
	});

	it("finds the `&` of each group holding the command", () => {
		for (const [command, before] of [
			["(npm run test) &", "(npm run test) "],
			["(npm run test)& x", "(npm run test)"],
			["{ npm run test; } & echo", "{ npm run test; } "],
			["if x; then npm run test; fi &", "if x; then npm run test; fi "],
			["(a; npm run test) > log &", "(a; npm run test) > log "],
			["echo $(npm run test) &", "echo $(npm run test) "],
			['echo "$(npm run test && b &)"', 'echo "$(npm run test && b '],
			['echo "x `npm run test \\"a\\" &` y"', 'echo "x `npm run test \\"a\\" '],
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([before]);
		expect(ampsOf("(npm run test &) &", "npm run test")).toEqual([
			"(npm run test ",
			"(npm run test &) ",
		]);
	});

	it("finds a for or select loop's `&` whatever its body's brackets (#6466)", () => {
		for (const command of [
			"for i in a b; do git push; done &",
			"for i in a b; { git push; } &",
			"for ((i=0;i<2;i++)) { git push; } &",
			"for i in a b\n\n{ git push; } &",
			"select i in a; { git push; } &",
			"for x { for y { git push; }; } &",
			"for x do\n{ git push; }\ndone &",
			"for i in $(echo a b); { git push; } &",
			"for i in a $(echo b) c\n{ git push; } &",
			"for i in `echo a b`; { git push; } &",
			"for x in a; { for y in $(echo b); { git push; }; } &",
			"for i in $(case x in a) echo b;; esac) c; { git push; } &",
		])
			expect(ampsOf(command, "git push"), command).toEqual([
				command.slice(0, -1),
			]);
	});

	it("finds the group's `&` past a NAME@() group under either extglob reading (#6424)", () => {
		for (const command of [
			"for i in a b; do f@() done; git push $i; done &",
			"{ sleep 1 & f@() }; git push; } &",
			"while :; do f@() done; git push; done &",
		])
			expect(ampsOf(command, "git push"), command).toEqual([
				command.slice(0, -1),
			]);
	});
});
