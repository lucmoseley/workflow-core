// @vitest-environment node

import { describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { dollarBrace } from "./sh-quote.mts";
import type { Command } from "./shell-parse.js";
import {
	commitPathsArgs,
	ghWords,
	gitWords,
	parseCommand,
	unwrap,
	walkCommands,
} from "./shell-parse.js";
import type { Unwrapped } from "./shell-words.js";
import {
	carriesVar,
	commandName,
	commitPathsParse,
	findStarts,
	gitValueFlags,
	isLastpipeMaybeFlagged,
	literal,
	literalPlaces,
	programSource,
	redirectOperatorAt,
	scanFlags,
	shellStringAt,
	stepGitOptions,
	tildeLiteral,
} from "./shell-words.js";

const each = <T>(
	command: string,
	fn: (cmd: Command, spans: string[]) => T,
): T[] => {
	const parsed = parseCommand(command, {});
	const out: T[] = [];
	walkCommands(parsed, (c) => out.push(fn(c, parsed.spans)), {
		judged: null,
		cwd: "/start",
		fallbackCwd: "/fx/shared",
		isDir: () => false,
	});
	return out;
};

const one = <T>(command: string, fn: (cmd: Command, spans: string[]) => T) => {
	const all = each(command, fn);
	expect(all).toHaveLength(1);
	return all[0] as T;
};

const bracket = (words: string[], spans: string[]) =>
	words.map((w) => `[${literal(w, spans).text}]`).join("");

describe("commandName (#2885)", () => {
	it.each([
		["gh", "gh"],
		["/usr/bin/gh", "gh"],
		["gh/", "gh"],
		["/usr/bin/gh//", "gh"],
		["ghx", "ghx"],
		["/gh/x", "x"],
		["/", "/"],
		["", ""],
	])("%j reads as %j", (word, name) => {
		expect(commandName(word)).toBe(name);
	});
});

describe("programSource (#3456, #4479, #7530)", () => {
	it.each([
		["node", ["-e", "x"], "inline"],
		["node", ["--no-warnings", "--eval=x"], "inline"],
		["node", ["-pe", "x"], "inline"],
		["node", ["-r", "dotenv/config", "-e", "x"], "inline"],
		["node", ["-c", "a.js"], "script"],
		["node", ["a.js", "-e"], "script"],
		["node", ["--", "a.js"], "script"],
		["node", ["-"], "stdin"],
		["node", ["--test-name-pattern", "x", "-e", "x"], "inline"],
		["nodejs", ["-p", "x"], "inline"],
		["bash", ["-c", "x"], "inline"],
		["bash", ["-ec", "x"], "inline"],
		["bash", ["-o", "pipefail", "-c", "x"], "inline"],
		["bash", ["-o", "pipefail", "a.sh"], "script"],
		["sh", ["-e", "a.sh"], "script"],
		["sh", ["-s", "arg"], "stdin"],
		["bash", ["+o", "pipefail", "-c", "x"], "inline"],
		["zsh", ["-c", "x"], "inline"],
		["perl", ["-e", "x"], "inline"],
		["ruby", ["-r", "json", "-e", "x"], "inline"],
		["python3", ["-c", "x"], "inline"],
		["python3", ["-uc", "x"], "inline"],
		["python3", ["-W", "ignore", "-c", "x"], "inline"],
		["python3", ["-Wignore", "-c", "x"], "inline"],
		["python3.12", ["-cprint(1)"], "inline"],
		["python3m", ["-c", "x"], "inline"],
		["python3", ["-m", "pip", "install", "-c", "x"], "script"],
		["python3", ["-u"], "stdin"],
		["python3", ["-", "arg"], "stdin"],
		["bash", ["/dev/stdin", "arg"], "stdin"],
		["sh", ["-e", "/proc/self/fd/0"], "stdin"],
		["node", ["/dev/fd/0"], "stdin"],
		["python3", ["--", "/dev/stdin"], "stdin"],
		["lua", ["-e", "x"], null],
	])("%s %j reads its program from %s", (interpreter, words, source) => {
		expect(programSource(interpreter, words)?.source ?? null).toBe(source);
	});

	it("names the script a valued flag's value precedes", () => {
		expect(programSource("node", ["-r", "a.js", "b.js", "-e"])).toEqual({
			source: "script",
			script: "b.js",
		});
		expect(
			programSource("node", ["--test", "--test-reporter", "spec", "a.js"]),
		).toEqual({ source: "script", script: "a.js" });
		expect(programSource("python3", ["--", "x.py"])).toEqual({
			source: "script",
			script: "x.py",
		});
		expect(programSource("python3", ["-m", "pip"])).toEqual({
			source: "script",
		});
	});

	it("skips the value of every flag `node --help` gives one (#8440, #8474)", () => {
		const help = keptSpawn("boundary").execFileSync(
			process.execPath,
			["--help"],
			{ encoding: "utf8" },
		);
		const programs = ["-e", "--eval", "--run"];
		const attachedOnly = [
			"--config-file",
			"--experimental-default-config-file",
		];
		const valued = [...help.matchAll(/^ +(-[\w, -]*)=[.[]/gm)]
			.flatMap(([, names = ""]) => names.split(", "))
			.filter((flag) => ![...programs, ...attachedOnly].includes(flag));
		expect(valued).toEqual(
			expect.arrayContaining(["-C", "--report-dir", "--inspect-port"]),
		);
		const unread = valued.filter(
			(flag) => programSource("node", [flag, "x", "a.js"])?.script !== "a.js",
		);
		expect(unread).toEqual([]);
	});

	// https://nodejs.org/docs/latest-v24.x/api/cli.html — `--config-file path` is
	// not supported, only `--config-file=path`
	it.each([
		[["--config-file", "a.js", "x"]],
		[["--config-file=c.json", "a.js", "x"]],
		[["--experimental-default-config-file", "a.js", "x"]],
	])(
		"reads the word after node's config file flag as the script: %j (#8474)",
		(words) => {
			expect(programSource("node", words)).toEqual({
				source: "script",
				script: "a.js",
			});
		},
	);

	it.each([
		[["--run", "test", "a.js"]],
		[["--run=test", "a.js"]],
		[["--no-warnings", "--run", "test"]],
	])("names no script file for `node --run`: %j (#8474)", (words) => {
		expect(programSource("node", words)).toEqual({ source: "script" });
	});
});

describe("a shell bundle's valued letters each take the next word (#6874)", () => {
	it.each([
		[["-cO", "lastpipe", "echo hi"], 2],
		[["-Oc", "lastpipe", "echo hi"], 2],
		[["-oO", "errexit", "lastpipe", "-c", "x"], 4],
		[["-c", "echo hi"], 1],
		[["-c", "-O", "lastpipe", "x"], 3],
		[["-c", "-", "x"], 2],
		[["-", "-c", "x"], null],
		[["-cO", "lastpipe"], null],
		[["-O", "lastpipe", "a.sh"], null],
	])("shellStringAt(bash, %j) is %j", (words, at) => {
		expect(shellStringAt("bash", words)).toBe(at);
	});

	it.each([
		[["-e", null, "-c", "x"], 3],
		[[null, "-c", "x"], 2],
		[["-c", null, "x"], 1],
		[["-e", null, "x"], null],
		[[null, null, "-o", "posix", "-c", "x"], 5],
		[["-s", null, "-c", "x"], 3],
		[[null, "posix", "-c", "x"], 3],
		[["--version", null, "-c", "x"], null],
	] as const)(
		"shellStringAt(bash, %j), past an unread option word, is %j (#7550)",
		(words, at) => {
			expect(shellStringAt("bash", [...words])).toBe(at);
		},
	);

	it.each([
		["bash", ["-Ox", "lastpipe", "a.sh"], "script", "a.sh"],
		["bash", ["-", "a.sh"], "script", "a.sh"],
		["bash", ["-"], "stdin", undefined],
		["bash", ["-sc", "x"], "inline", undefined],
		["bash", ["-cs", "x"], "inline", undefined],
	])("%s %j reads its program from %s", (shell, words, source, script) => {
		expect(programSource(shell, words)).toEqual(
			script === undefined ? { source } : { source, script },
		);
	});

	it.each([
		[["-cO", "lastpipe"], true],
		[["-Oo", "lastpipe", "errexit", "-c"], true],
		[["-oO", "lastpipe", "errexit", "-c"], false],
		[["-O", "lastpipe", "+O", "lastpipe"], false],
		[["-O", null], true],
		[["-i", "+O", "lastpipe"], true],
		[["-c", null], true],
		[["-c", "x", null], false],
		[["-", "-O", "lastpipe"], false],
	])("isLastpipeMaybeFlagged(%j) is %j", (flags, may) => {
		expect(isLastpipeMaybeFlagged(flags)).toBe(may);
	});
});

describe("ghWords (#772)", () => {
	const read = (command: string) =>
		each(command, (c, spans) => {
			const [r] = ghWords(c);
			return r ? bracket(r.args, spans) : "none";
		});

	it.each([
		["gh pr create", "[pr][create]"],
		["/usr/bin/gh pr create", "[pr][create]"],
		[`"gh" "pr" create`, "[pr][create]"],
		["gh -R o/r pr create", "[pr][create]"],
		["gh --repo o/r workflow run ci.yml", "[workflow][run][ci.yml]"],
		["timeout 60 gh workflow run ci.yml", "[workflow][run][ci.yml]"],
		["timeout -s KILL 5 gh api /x", "[api][/x]"],
		["watch -n 2 gh run list", "[run][list]"],
		["watch -C -d gh run list", "[run][list]"],
		["watch -n 2 -- 'gh run list'", "[run][list]"],
		["env A=1 nohup gh api /x", "[api][/x]"],
		["gh --repo=$R workflow run ci.yml", "[workflow][run][ci.yml]"],
		["gh -R$R pr create", "[pr][create]"],
	])("reads %s from its command word on", (command, words) => {
		expect(read(command)).toEqual([words]);
	});

	it.each([
		"gh pr create --help",
		"gh pr create -h",
		"gh --help pr create",
		`gh pr create "--help"`,
	])("answers nothing for %s, which only prints usage", (command) => {
		expect(read(command)).toEqual(["none"]);
	});

	it("answers nothing for a command that is not gh", () => {
		expect(read("git push origin main")).toEqual(["none"]);
	});

	it("answers each segment on its own", () => {
		expect(read("gh pr create && gh issue list")).toEqual([
			"[pr][create]",
			"[issue][list]",
		]);
	});

	it.each([
		`bash <<<"gh pr create"`,
		"bash <<OUT\ngh pr create\nOUT",
		`bash <<<"bash <<<'gh pr create'"`,
		`bash -c "bash <<<'gh pr create'"`,
	])("reads the gh call a shell takes from stdin in %s (#6689)", (command) => {
		expect(read(command)).toEqual(["[pr][create]"]);
	});

	const repoOf = (command: string) =>
		one(command, (c) => {
			const r = ghWords(c)[0]?.repo;
			return r ? `${r.known ? "" : "?"}${r.text}` : "none";
		});

	it.each([
		["gh -R o/r pr create", "o/r"],
		["gh --repo o/r pr create", "o/r"],
		["gh --repo=o/r pr create", "o/r"],
		["gh -Ro/r pr create", "o/r"],
		["gh -R o/r --repo=p/q pr create", "p/q"],
		["gh pr create", "none"],
		["gh --repo= pr create", "none"],
		[`gh -R "" pr create`, "none"],
		["gh -R o/r --repo= pr create", "none"],
		[`gh "--repo=o/r" pr create`, "o/r"],
		[`gh '-Ro/r' pr create`, "o/r"],
		[`gh -R"o/r" pr create`, "o/r"],
		[`gh "-R"o/r pr create`, "o/r"],
		["gh \\-Ro/r pr list", "o/r"],
		["gh -R 'o/r' pr create", "o/r"],
		["gh --repo=$R pr create", "?$R"],
		[`gh "--repo=$R" pr create`, "?$R"],
		[`gh "-R$R" pr create`, "?$R"],
		[`gh '--repo=$R' pr create`, "$R"],
	])("keeps the repo %s stepped over", (command, repo) => {
		expect(repoOf(command)).toBe(repo);
	});

	it("answers nothing where -R has no value left", () => {
		expect(one("gh -R", (c) => ghWords(c))).toEqual([]);
	});
});

describe("gitWords (#2383)", () => {
	const read = (command: string) =>
		each(command, (c, spans) => {
			const [r] = gitWords(c);
			return r ? `${r.sub}:${bracket(r.args, spans)}` : "none";
		});

	it.each([
		["git commit -m x", "commit:[-m][x]"],
		["/usr/bin/git commit -m x", "commit:[-m][x]"],
		["git -C /r -c a.b=1 --no-pager commit -m x", "commit:[-m][x]"],
		["git --git-dir=/r/.git commit", "commit:"],
		[
			"git --namespace n --work-tree /w --git-dir /g --exec-path=/e --shallow-file s commit",
			"commit:",
		],
		["git --exec-path commit", "commit:"],
		["timeout 60 git commit -m x", "commit:[-m][x]"],
		["env A=1 git commit -m 'a b'", "commit:[-m][a b]"],
	])("reads %s from its subcommand on", (command, words) => {
		expect(read(command)).toEqual([words]);
	});

	it.each(["git", "git -C /r", "gh pr create"])(
		"answers nothing for %s, which runs no git subcommand",
		(command) => {
			expect(read(command)).toEqual(["none"]);
		},
	);

	it("reads a quoted subcommand through literal", () => {
		expect(read(`git "commit" -m x`)).toEqual(["commit:[-m][x]"]);
	});

	it.each([
		`bash <<<"git commit -m x"`,
		"bash <<OUT\ngit commit -m x\nOUT",
		`bash <<<"bash <<<'git commit -m x'"`,
	])("reads the git call a shell takes from stdin in %s (#6689)", (command) => {
		expect(read(command)).toEqual(["commit:[-m][x]"]);
	});

	it.each([
		`git "-C" /tmp commit -m x`,
		`git "--no-pager" commit -m x`,
		`git "-c" k=v commit -m x`,
	])("steps a quoted option of git's own in %s (#5076)", (command) => {
		expect(read(command)).toEqual(["commit:[-m][x]"]);
	});

	it("hands the words after the subcommand over raw, still masked", () => {
		const args = one('git commit -m "a b"', (c) => gitWords(c)[0]?.args);
		expect(args?.[1]).not.toBe("a b");
	});
});

describe("literal reads $'…' and $\"…\" (#5951)", () => {
	const text = (command: string) =>
		one(command, (c, spans) => bracket(c.words.slice(1), spans));

	it.each([
		["echo $'x'", "[x]"],
		['echo $"x"', "[x]"],
		["echo a$'b'c", "[abc]"],
		["echo $'\\x41\\047\\n\\t'", "[A'\n\t]"],
		["echo $'it\\'s'", "[it's]"],
		["echo $'a\\0b'", "[a]"],
		["echo $'\\q'", "[\\q]"],
		["echo $$'x'", "[$$x]"],
		["echo \\$'x'", "[$x]"],
		["echo $'$x'", "[$x]"],
	])("reads %s as %s", (command, expected) => {
		expect(text(command)).toBe(expected);
	});

	it("reads $'…' as a known word, $\"…\" as unknown where it expands", () => {
		const known = (command: string) =>
			one(command, (c, spans) => literal(c.words[1] ?? "", spans).known);
		expect(known("echo $'x'")).toBe(true);
		expect(known("echo $'$x'")).toBe(true);
		expect(known('echo $"$x"')).toBe(false);
	});
});

describe("tildeLiteral (#6574)", () => {
	const read = (command: string) =>
		one(command, (c, spans) => tildeLiteral(c.words[1] ?? "", spans, false));

	it.each([
		["cat ~/b.md", "~/b.md"],
		["cat ~", "~"],
		["cat ~u/b.md", "~u/b.md"],
	])("flags the leading tilde prefix of %s", (command, text) => {
		expect(read(command)).toEqual({ text, tilde: true });
	});

	it.each([
		['cat ~""/b.md', "~/b.md"],
		["cat \\~/b.md", "~/b.md"],
		["cat b.md", "b.md"],
	])("reads %s as known text with no tilde to expand", (command, text) => {
		expect(read(command)).toEqual({ text, tilde: false });
	});

	it.each(["cat ~/$x", "cat ~/{a,b}", "cat a=~/b.md"])(
		"returns null for %s, which expands past a leading tilde",
		(command) => {
			expect(read(command)).toBeNull();
		},
	);

	it.each(["cat a[x[0]]=~/b.md", `cat a[${dollarBrace("x:-{]")}]=~/b.md`])(
		"returns null for %s, whose subscript closes where bash closes it, so the tilde expands (#6583)",
		(command) => {
			expect(read(command)).toBeNull();
		},
	);

	it.each([
		["--body-file=~/b.md", "flags the leading tilde prefix of cat ~/b.md"],
		["--body-file=a=~/b.md", "returns null for cat a=~/b.md"],
	])(
		"reads the value joined in %s with no tilde to expand; its unjoined pair %s (#6611)",
		(word) => {
			const flag = "--body-file=";
			expect(
				one(`gh ${word}`, (c, spans) =>
					tildeLiteral((c.words[1] ?? "").slice(flag.length), spans, true),
				),
			).toEqual({ text: word.slice(flag.length), tilde: false });
		},
	);
});

describe("stepGitOptions (#5076)", () => {
	const step = (command: string) =>
		each(command, (c, spans) => {
			const seen: string[] = [];
			const i = stepGitOptions(c.words, spans, (w, next) =>
				seen.push(
					`[${w}>${next === undefined ? "" : literal(next, spans).text}]`,
				),
			);
			return `${i}:${seen.join("")}`;
		});

	it.each([
		["git commit", "1:"],
		["git -C /r --no-pager commit", "4:[-C>/r][--no-pager>commit]"],
		[`git "-c" a=b checkout x`, "3:[-c>a=b]"],
		["git -c a.b=1 --git-dir x checkout y", "5:[-c>a.b=1][--git-dir>x]"],
		["git -c checkout x", "3:[-c>checkout]"],
		["git --git-dir=/g commit", "2:[--git-dir=/g>commit]"],
		["git -C", "3:[-C>]"],
		[`git "$O" commit`, "1:"],
	])("steps %s to %s", (command, answer) => {
		expect(step(command)).toEqual([answer]);
	});
});

describe("carriesVar (#1499)", () => {
	const carriesFoo = (command: string) =>
		each(command, (c, spans) =>
			carriesVar("FOO", c.leading, unwrap(c.words, spans)[0], spans)
				? "yes"
				: "no",
		);

	it.each([
		["FOO=1 npm run test", "a leading assignment"],
		["env FOO=1 npm run test", "an assignment an env carried"],
		["env A=/x/y FOO=1 npm run test", "env with a /-valued earlier assignment"],
		["time FOO=1 npm run test", "a keyword-led command (#1013)"],
		["env -i FOO=1 npm run test", "an assignment after env's reset (#6854)"],
		["sudo FOO=1 npm run test", "an assignment after sudo's reset (#6854)"],
		["FOO=1 env -u BAR npm run test", "a different NAME unset (#6854)"],
		[
			"env -u FOO FOO=1 npm run test",
			"a NAME set again after its unset (#6854)",
		],
		["FOO=1 sudo -E npm run test", "sudo -E keeping it (#6854)"],
		[
			"env FOO='1' npm run test",
			"a quoted value, pair of the quoted empty (#7850)",
		],
		[
			`bash -c 'FOO="1" npm run test'`,
			"a script's quoted prefix, pair of its quoted empty (#7850)",
		],
	])("answers yes for %s (%s)", (command) => {
		expect(carriesFoo(command)).toEqual(["yes"]);
	});

	it.each([
		["FOO= npm run test", "an empty value"],
		["npm run test -- FOO=1", "a NAME after the command word"],
		["BAR=1 npm run test", "a different NAME"],
		["env BAR=1 npm run test", "a different NAME through env"],
		["FOO=1 env -i npm run test", "env -i dropping it (#6854)"],
		["env FOO=1 env - npm run test", "env - dropping it (#6854)"],
		["FOO=1 env --ignore-env npm run test", "a long reset abbreviated (#6854)"],
		["FOO=1 env -u FOO npm run test", "env -u removing it (#6854)"],
		["FOO=1 env --unset=FOO npm run test", "env --unset= removing it (#6854)"],
		["FOO=1 sudo npm run test", "sudo resetting the environment (#6854)"],
		["FOO=1 FOO= npm run test", "a later empty value (#6854)"],
		["FOO=1 env FOO= npm run test", "a later empty value env carried (#6854)"],
		["FOO=1 bash -c 'FOO= npm run test'", "a script's empty prefix (#6854)"],
		["env FOO='' npm run test", "a quoted empty value (#7850)"],
		[
			`FOO=1 bash -c 'FOO="" npm run test'`,
			"a script's quoted empty prefix (#7850)",
		],
	])("answers no for %s (%s)", (command) => {
		expect(carriesFoo(command)).toEqual(["no"]);
	});

	it("answers each segment on its own", () => {
		expect(carriesFoo("FOO=1 npm run test && npm run test")).toEqual([
			"yes",
			"no",
		]);
	});
	it("drops it for a script's runs after an unset in that script (#6854)", () => {
		const runs = each(`FOO=1 bash -c 'npm t; unset FOO; npm t'`, (c, spans) =>
			unwrap(c.words, spans).map((r) => carriesVar("FOO", c.leading, r, spans)),
		);
		expect(runs).toEqual([[true, true, false]]);
	});
});

const buildUnwrapped = (over: Partial<Unwrapped>): Unwrapped => ({
	words: [],
	wrapperWords: [],
	typedWrappers: [],
	chdirs: [],
	unread: [],
	watched: false,
	launched: null,
	fallback: null,
	envClears: [],
	scriptVars: null,
	scriptEnv: null,
	placed: null,
	...over,
});

describe("unwrap (mantahostels#2511, mantahostels#2524, mantahostels#2552)", () => {
	it("answers one run for words that run one command", () => {
		expect(
			one("env FOO=1 nohup npm test", (c, spans) => unwrap(c.words, spans)),
		).toEqual([
			buildUnwrapped({
				words: ["npm", "test"],
				wrapperWords: ["FOO=1"],
				typedWrappers: [[0], [1], [2]],
			}),
		]);
	});

	const strip = (command: string) =>
		one(command, (c, spans) => unwrap(c.words, spans)[0]);

	it.each([
		["nohup npm test", ["npm", "test"]],
		["/usr/bin/env npm test", ["npm", "test"]],
		["setsid nice -n 5 ionice -c 3 npm test", ["npm", "test"]],
		["stdbuf -o L xargs -n 1 rm", ["rm"]],
		["sudo -u root -g wheel npm test", ["npm", "test"]],
		["sudo -S npm test", ["npm", "test"]],
		["env -C /x git push", ["git", "push"]],
		["command time npm test", ["npm", "test"]],
	])("strips the wrappers off %s", (command, words) => {
		expect(strip(command).words).toEqual(words);
	});

	it("steps timeout's duration, a bare positional, and its valued flags", () => {
		expect(strip("timeout -k 5 -s KILL 60 npm test").words).toEqual([
			"npm",
			"test",
		]);
	});

	it.each(["timeout 60", "timeout -k", "sudo -u", "nice -n"])(
		"answers no words for %s, which runs out mid-strip",
		(command) => {
			expect(strip(command).words).toEqual([]);
		},
	);

	it.each([
		["env -C /x git status", ["/x"]],
		["env -C/x git status", ["/x"]],
		["env --chdir /x git status", ["/x"]],
		["env --chdir=/x git status", ["/x"]],
		["sudo -D /x git status", ["/x"]],
		["sudo -C 3 git status", []],
		["timeout 5 git status", []],
	])("reads the directory %s moves to", (command, chdirs) => {
		const stripped = strip(command);
		expect(stripped.chdirs.map((c) => c.dir)).toEqual(chdirs);
		expect(stripped.words[0]).toBe("git");
	});

	it("stops at an assignment after any wrapper but env, which execs it", () => {
		expect(strip("nohup FOO=1 npm test")).toEqual(
			buildUnwrapped({
				words: ["FOO=1", "npm", "test"],
				typedWrappers: [[0]],
			}),
		);
	});

	it("keeps env's assignments as wrapper words, whole (#1499)", () => {
		expect(strip("env A=/x/y FOO=1 npm test")).toEqual(
			buildUnwrapped({
				words: ["npm", "test"],
				wrapperWords: ["A=/x/y", "FOO=1"],
				typedWrappers: [[0], [1], [2]],
			}),
		);
	});

	it("strips bg-run.sh run and its job name (mantahostels#1900)", () => {
		expect(strip("scripts/bg-run.sh run suite npm test").words).toEqual([
			"npm",
			"test",
		]);
	});

	it("answers no words for bg-run.sh run with a job name and no command (mantahostels#1900)", () => {
		expect(strip("bg-run.sh run suite").words).toEqual([]);
	});

	it.each(["bg-run.sh run", "bg-run.sh status suite"])(
		"leaves %s standing, a malformed or other bg-run.sh call",
		(command) => {
			expect(strip(command).words[0]).toBe("bg-run.sh");
		},
	);

	it.each([
		["bash scripts/bg-run.sh run n a b", ["a", "b"]],
		["sh ./scripts/bg-run.sh run n npm test", ["npm", "test"]],
	])(
		"strips the shell head of %s as the bare launch (#7809)",
		(command, words) => {
			expect(strip(command).words).toEqual(words);
		},
	);

	it.each([
		"bash scripts/bg-run.sh status n",
		"bash scripts/bg-run.sh run n",
		"bash scripts/bg-run.sh wait n",
	])("leaves %s standing (#7809)", (command) => {
		expect(strip(command).words).toEqual(command.split(" "));
	});

	it("splits env -S's string, not skipping it", () => {
		expect(strip(`env -S 'FOO=1 npm run test'`)).toEqual(
			buildUnwrapped({
				words: ["npm", "run", "test"],
				wrapperWords: ["FOO=1"],
				typedWrappers: [[0, 1]],
			}),
		);
	});

	it("splits a --split-string= value the same way", () => {
		expect(strip("env --split-string=npm test").words).toEqual(["npm", "test"]);
	});
});

describe("unwrap reads the commands find's exec actions run (#6855)", () => {
	const runs = (command: string) =>
		one(command, (c, spans) =>
			unwrap(c.words, spans).map((r) => ({
				words: r.words.map((w) => literal(w, spans).text),
				dirs: r.chdirs.map((d) => d.dir),
			})),
		);

	it.each([
		[
			"find . -exec gh pr create --fill \\;",
			[["gh", "pr", "create", "--fill"]],
		],
		["find . -ok rm {} ';'", [["rm", "{}"]]],
		["find . -exec grep -l x {} +", [["grep", "-l", "x", "{}"]]],
		["find . -exec echo {} x + \\;", [["echo", "{}", "x", "+"]]],
		[
			"find . -name x -exec grep -l x {} \\; -exec rm {} \\;",
			[
				["grep", "-l", "x", "{}"],
				["rm", "{}"],
			],
		],
	])("keeps find's run and queues each action's in %s", (command, queued) => {
		const [find, ...rest] = runs(command);
		expect(find?.words[0]).toBe("find");
		expect(rest.map((r) => r.words)).toEqual(queued);
		expect(rest.every((r) => r.dirs.length === 0)).toBe(true);
	});

	it.each([
		[
			"find . -name -exec -exec gh pr create {} \\;",
			["gh", "pr", "create", "{}"],
		],
		["find . -path -ok -exec gh pr create \\;", ["gh", "pr", "create"]],
		["find . -newermt -ok -exec gh pr create \\;", ["gh", "pr", "create"]],
		["find . -fprintf f -exec -exec gh pr create \\;", ["gh", "pr", "create"]],
		[
			"find . -xattrname -exec -o -exec gh pr create \\;",
			["gh", "pr", "create"],
		],
	])("reads past a test's value, as find does, in %s", (command, queued) => {
		expect(
			runs(command)
				.slice(1)
				.map((r) => r.words),
		).toEqual([queued]);
	});

	it("ends an action at each word whose text it cannot know, and at its literal end", () => {
		expect(
			runs("find . -exec gh pr create $T -exec rm {} \\;")
				.slice(1)
				.map((r) => r.words),
		).toEqual([
			["gh", "pr", "create"],
			["gh", "pr", "create", "$T", "-exec", "rm", "{}"],
			["rm", "{}"],
		]);
	});

	it.each([
		["find . -execdir git push origin main \\;", ["."]],
		["find -okdir git push {} ';'", ["."]],
		["find -L a b -execdir git push {} +", ["a", ".", "b"]],
		["find /x/y.js -execdir git push {} +", ["/x/y.js", "/x"]],
	])(
		"runs %s's -execdir command at each start point and its parent",
		(command, starts) => {
			const [, ...rest] = runs(command);
			expect(rest.map((r) => r.dirs)).toEqual(starts.map((s) => [s]));
			expect(rest.every((r) => r.words[0] === "git")).toBe(true);
		},
	);

	it.each([
		"find . -name x -print",
		"find . -exec rm {}",
		"find . -execdir git push origin main +",
		"find . -ok gh pr create {} +",
		"find . -okdir gh pr create {} +",
	])("queues nothing for %s, whose action runs nothing", (command) => {
		expect(runs(command)).toHaveLength(1);
	});
});

describe("unwrap reads a wrapper as the shell hands it over (#4046)", () => {
	const strip = (command: string) =>
		one(command, (c, spans) => unwrap(c.words, spans)[0]);

	it.each([
		[`env -S 'npm run "test"'`, ["npm", "run", "test"], "its double quotes"],
		[`env -S "npm run 'te st'"`, ["npm", "run", "te st"], "its single quotes"],
		[
			`env -S 'npm test\nrm -rf x'`,
			["npm", "test", "rm", "-rf", "x"],
			"a newline",
		],
		[`env -S 'npm\\_test'`, ["npm", "test"], "\\_ outside quotes"],
		[`env -S '"npm\\_test"'`, ["npm test"], "\\_ inside quotes"],
		[`env -S 'npm test #x'`, ["npm", "test"], "a comment"],
		[`env -S 'npm test\\c x'`, ["npm", "test"], "\\c"],
	])("splits %s as env does, with %j (%s)", (command, words) => {
		expect(strip(command).words).toEqual(words);
	});

	it("keeps a space inside env -S's double quotes in its word (#4046)", () => {
		expect(strip(`env -S 'npm run "te st"'`).words).toEqual([
			"npm",
			"run",
			"te st",
		]);
	});

	it("reads \\' inside env -S's single quotes as a quote (#4046)", () => {
		expect(strip(`env -S "'it\\\\'s'"`).words).toEqual(["it's"]);
	});

	it.each([
		[`env -S 'flock /l -c "\\ngit push"'`, "flock -c"],
		[`env -S 'watch "\\n  \\ngit push"'`, "watch, past a whitespace-only line"],
		[`env -S 'flock /l -c "# note\\ngit push"'`, "past a comment line"],
		[`env -S 'flock /l -c "git push # x\\ntrue"'`, "stopping at its first"],
	])("reads %s's first command past its blank lines (%s, #4281)", (command) => {
		expect(strip(command).words).toEqual(["git", "push"]);
	});

	it("answers no words for a -c string of blank lines alone (#4281)", () => {
		expect(strip(`env -S 'flock /l -c "\\n\\n"'`).words).toEqual([]);
	});

	it("answers no words for flock -c with no string after it (#4046)", () => {
		expect(strip("flock /l -c").words).toEqual([]);
	});

	it("moves nowhere on a --chdir its wrapper does not take (#4134)", () => {
		const stripped = strip("nice --chdir npm test");
		expect(stripped.chdirs).toEqual([]);
		expect(stripped.words).toEqual(["npm", "test"]);
	});

	it.each([
		[`'env' npm test`, "a quoted wrapper"],
		[`"timeout" 5 npm test`, "a double-quoted wrapper"],
		["\\env npm test", "an escaped wrapper"],
		[`env "-C" /x npm test`, "a quoted flag"],
		["env -iC /x npm test", "a cluster ending in a valued flag"],
		["env -vC/x npm test", "a cluster with its value stuck on"],
		["env --ch=/x npm test", "an abbreviated long flag"],
		["env --ch /x npm test", "an abbreviated long flag apart"],
		[`env -vS "npm test"`, "-S at a cluster's end"],
		[`env -S"npm test"`, "-S with its string stuck on"],
		[`env --s="npm test"`, "an abbreviated --split-string"],
		[`env -S "-C /x npm test"`, "a flag inside the -S string"],
		["env - npm test", "a lone dash"],
		["env -- npm test", "a bare --"],
		["builtin command npm test", "builtin"],
		["exec -a name npm test", "exec"],
		["flock /l npm test", "flock's file"],
		["flock -w 1 /l npm test", "flock -w"],
		["flock -nw1 /l npm test", "flock's cluster"],
		["flock --w 1 /l npm test", "flock's abbreviation"],
		[`flock /l -c "npm test"`, "flock -c"],
		[`flock /l --command "npm test"`, "flock --command"],
		["taskset 1 npm test", "taskset's mask"],
		["taskset -ac 0 npm test", "taskset's cluster"],
		["/usr/bin/time -o f npm test", "time's -o"],
		["/usr/bin/time -ao f npm test", "time's cluster"],
		["/usr/bin/time --out=f npm test", "time's abbreviation"],
		["timeout -vs KILL 5 npm test", "timeout's cluster"],
		["timeout -k1 5 npm test", "timeout's stuck value"],
		["timeout --sig KILL 5 npm test", "timeout's abbreviation"],
		["nice --adj 5 npm test", "nice's abbreviation"],
		["nice -5 npm test", "nice's old form"],
		["ionice -tc 3 npm test", "ionice's cluster"],
		["xargs --max-lines npm test", "an optional value, never the next word"],
		["xargs -i npm test", "a short optional value"],
	])("strips %s (%s)", (command) => {
		expect(strip(command).words).toEqual(["npm", "test"]);
	});

	it.each([
		["env -iC /x git status", ["/x"]],
		["env -vC/x git status", ["/x"]],
		["env --ch=/x git status", ["/x"]],
		[`env -S "-C /x git status"`, ["/x"]],
		["sudo -nD /x git status", ["/x"]],
		["sudo --chd /x git status", ["/x"]],
	])("reads the directory %s's spelling moves to", (command, chdirs) => {
		const stripped = strip(command);
		expect(stripped.chdirs.map((c) => c.dir)).toEqual(chdirs);
		expect(stripped.words[0]).toBe("git");
	});

	it.each([
		[`env "FOO=1" npm test`, "FOO=1"],
		[`env 'FOO'=1 npm test`, "FOO=1"],
		["env 1=2 npm test", "1=2"],
		["env ./a=b npm test", "./a=b"],
	])("takes %s's assignment, however spelt", (command, word) => {
		const stripped = strip(command);
		expect(stripped.wrapperWords).toEqual([word]);
		expect(stripped.words).toEqual(["npm", "test"]);
	});

	it("reads no flag after env's first assignment, which it would exec", () => {
		expect(strip("env A=1 -C /x git status")).toEqual(
			buildUnwrapped({
				words: ["-C", "/x", "git", "status"],
				wrapperWords: ["A=1"],
				typedWrappers: [[0], [1]],
			}),
		);
	});

	it.each([
		["flock /l nice npm test", ["npm", "test"]],
		["flock /l exec npm test", ["npm", "test"]],
		["flock /l echo hi", ["echo", "hi"]],
		["flock /l /usr/local/bin/npm test", ["/usr/local/bin/npm", "test"]],
		["flock - npm test", ["npm", "test"]],
		["flock /l -n npm test", ["-n", "npm", "test"]],
	])(
		"reads no option in the command after flock's file: %s",
		(command, words) => {
			expect(strip(command).words).toEqual(words);
		},
	);

	it("splits each word watch hands sh -c, joined or not", () => {
		const stripped = strip(`watch npm 'run test'`);
		expect(stripped.words).toEqual(["npm", "run", "test"]);
		expect(stripped.watched).toBe(true);
	});

	it("takes sudo's assignment as a word of its own", () => {
		const stripped = strip("sudo FOO=1 npm test");
		expect(stripped.wrapperWords).toEqual(["FOO=1"]);
		expect(stripped.words).toEqual(["npm", "test"]);
	});

	it("leaves a wrapper its caller judges standing, past the ones it strips", () => {
		const { words } = one(
			"nohup taskset 1 yes",
			(c, spans) => unwrap(c.words, spans, ["taskset"])[0],
		);
		expect(words).toEqual(["taskset", "1", "yes"]);
	});

	it("reads no flags on a word it cannot name", () => {
		expect(strip("$W -C /x git status").words[0]).toBe("$W");
	});
});

describe("unwrap reads every command a -c string runs (#4699)", () => {
	const runs = (command: string) =>
		one(command, (c, spans) =>
			unwrap(c.words, spans).map((r) => r.words.join(" ")),
		);

	it.each([
		[`env -S 'flock /l -c "true\\ngit push"'`, "a second line"],
		[`env -S 'flock /l -c "true\\r\\ngit push"'`, "a \\r\\n line end"],
		[`flock /l -c "true; git push"`, "a ;"],
		[`flock /l -c "true && git push"`, "a &&"],
		[`flock /l -c "true | git push"`, "a |"],
		[`flock /l -c "true |& git push"`, "a |&"],
	])("reads git push from %s (%s)", (command) => {
		expect(runs(command)).toContain("git push");
	});

	it.each([
		[`flock /l -c "git push 2>&1"`, "2>&1"],
		[`flock /l -c "git push >| log"`, ">|"],
		[`flock /l -c "git push &> log"`, "&>"],
	])("leaves %s one command, its %s a redirection", (command) => {
		expect(runs(command)).toHaveLength(1);
	});

	it("reads a -cO bundle's script past the O's value (#6874)", () => {
		expect(runs(`bash -cO lastpipe "git push"`)).toEqual(["git push"]);
	});

	it("answers the runs in the order sh runs them", () => {
		expect(runs(`flock /l -c "a\nflock /m -c b\nd"`)).toEqual(["a", "b", "d"]);
	});

	it("drops the rest of a line from its comment, not the lines after it", () => {
		expect(runs(`flock /l -c "a # b; c\nd"`)).toEqual(["a", "d"]);
	});

	it("strips each later command's own wrappers", () => {
		expect(runs(`flock /l -c "true\nnohup git push"`)).toEqual([
			"true",
			"git push",
		]);
	});

	it("carries the wrappers stripped before the string to each later run", () => {
		const later = one(
			`env -C /d A=1 flock /l -c "true; git push"`,
			(c, spans) => unwrap(c.words, spans).at(1),
		);
		expect(later).toEqual(
			buildUnwrapped({
				words: ["git", "push"],
				wrapperWords: ["A=1"],
				typedWrappers: [[0, 1, 2], [3], [4, 5, 6, 7]],
				chdirs: [{ dir: "/d", read: true, holds: "always" }],
				launched: {
					wordIndices: [7],
					text: "true; git push",
					entry: {
						scriptEnv: {
							wrapperWords: ["A=1"],
							envClears: [],
							outermost: true,
							typedWords: ['"true; git push"'],
						},
						chdirs: [{ dir: "/d", read: true, holds: "always" }],
						launch: { lastpipe: false, lastpipeEnv: false, keyword: false },
						allexport: null,
						unplacedReset: false,
					},
					innermost: {
						lastpipe: false,
						lastpipeEnv: false,
						keyword: false,
						ownEnvFrom: 1,
					},
					opens: false,
					sourced: false,
				},
				scriptVars: new Map(),
				scriptEnv: {
					wrapperWords: ["A=1"],
					envClears: [],
					outermost: true,
					typedWords: ['"true; git push"'],
				},
			}),
		);
	});

	it.each([
		[`sh -c "true; git push"`, ["true", "git push"]],
		[`bash -c 'git push' argv0 a b`, ["git push"]],
		[`/bin/bash -ec "git push"`, ["git push"]],
		[`bash -o pipefail +o errexit -c "git push"`, ["git push"]],
		[`bash -c -- "git push"`, ["git push"]],
		[`zsh -c "nohup git push"`, ["git push"]],
		[`timeout 5 dash -c "git push"`, ["git push"]],
		[`sh -c "sh -c 'git push'"`, ["git push"]],
		["bash script.sh -c x", ["bash script.sh -c x"]],
		["bash -c", ["bash -c"]],
		["sh -s -c x", ["x"]],
		["bash -sc x", ["x"]],
		["sh -s x", ["sh -s x"]],
		["bash -- -c x", ["bash -- -c x"]],
	])("reads a shell's -c string as its runs: %s (#6047)", (command, want) => {
		expect(runs(command)).toEqual(want);
	});

	it("leaves a shell standing where its caller judges it (#6047)", () => {
		expect(
			one(`sh -c "git push"`, (c, spans) =>
				unwrap(c.words, spans, ["sh"]).map((r) =>
					r.words.map((w) => literal(w, spans).text),
				),
			),
		).toEqual([["sh", "-c", "git push"]]);
	});

	it.each([
		[`bash -c "npm test" argv0`, [2]],
		['flock "x &" -c "x &"', [3]],
		['env -C /d flock -n /l --command "npm test"', [7]],
		[`flock /l -c "flock /m -c 'npm test'"`, [3]],
		["watch -n 5 \"npm run test\" 'x & y'", [3, 4]],
		["watch -n 5 npm run test", [3, 4, 5]],
		[`env -S "flock /l -c 'npm test'"`, [2]],
		["nohup npm test", null],
	])("names the words %s took its script from (#5846)", (command, at) => {
		const got = one(command, (c, spans) => unwrap(c.words, spans));
		expect(got.length).toBeGreaterThan(0);
		expect(got.map((run) => run.launched?.wordIndices ?? null)).toEqual(
			got.map(() => at),
		);
	});

	it.each([
		["env -C /d git status", true],
		["env -C '$X' git status", true],
		["env --chdir='~' git status", true],
		["env -C $X git status", false],
		['env -C "$X/d" git status', false],
		["env --chdir=$X git status", false],
		["env -C ~ git status", false],
		["sudo -D ~/w git status", false],
		["env -C /a* git status", false],
		["env -C '/a*' git status", true],
		['flock /l -c "cd /d; git status"', true],
	])(
		"says whether %s names its directory in words read whole (#4869)",
		(command, whole) => {
			const chdirs = one(command, (c, spans) =>
				unwrap(c.words, spans).flatMap((r) => r.chdirs),
			);
			expect(chdirs.map((c) => c.read)).toEqual([whole]);
		},
	);

	it("keeps a first run's own env off the runs after it", () => {
		const later = one(`flock /l -c "env A=1 true; git push"`, (c, spans) =>
			unwrap(c.words, spans).at(1),
		);
		expect(later?.wrapperWords).toEqual([]);
	});

	it("reads watch -x's words as one command", () => {
		expect(runs(`watch -x echo "a; git push"`)).toHaveLength(1);
	});

	it("marks each of watch's runs watched", () => {
		const watched = one(`watch "true; git push"`, (c, spans) =>
			unwrap(c.words, spans).map((r) => r.watched),
		);
		expect(watched).toEqual([true, true]);
	});

	const read = (command: string) =>
		one(command, (c, spans) =>
			unwrap(c.words, spans).map((r) =>
				[
					bracket(r.words, spans),
					bracket(r.wrapperWords, spans),
					r.chdirs
						.map(
							(d) =>
								`[${[literal(d.dir, spans).text, d.holds, d.chained && "chained", d.opensScope && "opens", d.depth && `depth ${d.depth}`, d.settles !== undefined && `settles ${d.settles}`].filter(Boolean).join(" ")}]`,
						)
						.join(""),
				].join("|"),
			),
		);

	it.each([
		[`flock /l -c "if true; then git push; fi"`, "then"],
		[`flock /l -c "{ git push; }"`, "{"],
		[`flock /l -c "(git push)"`, "("],
		[`flock /l -c "! git push"`, "!"],
		[`flock /l -c 'git "push"'`, "a quoted word"],
		[`flock /l -c 'echo $(git push)'`, "a $(…)"],
	])("reads git push from %s (%s, #4863)", (command) => {
		expect(read(command)).toContain("[git][push]||");
	});

	it("leaves a ; inside quotes in its command (#4863)", () => {
		expect(read(`flock /l -c 'echo "a; git push"'`)).toEqual([
			"[echo][a; git push]||",
		]);
	});

	it.each([
		[`flock /l -c "GIT_DIR=/x git push"`, "[git][push]|[GIT_DIR=/x]|"],
		[
			`flock /l -c "GH_REPO=a/b gh issue close 1"`,
			"[gh][issue][close][1]|[GH_REPO=a/b]|",
		],
	])(
		"puts the leading assignment of %s in its run's wrapperWords (#4863)",
		(command, run) => {
			expect(read(command)).toEqual([run]);
		},
	);

	it("spells a -c string's moves from where it started, a relative one as written (#7755)", () => {
		expect(
			read(`flock /l -c "cd sub; git a; cd /b && git c; cd ..; git d"`),
		).toEqual([
			"[cd][sub]||",
			"[git][a]||[sub if-dir]",
			"[cd][/b]||[sub if-dir]",
			"[git][c]||[/b if-dir]",
			"[cd][..]||[/b if-dir]",
			"[git][d]||[/b/.. if-dir]",
		]);
	});

	it.each([
		"c && cd b; git a",
		"cd a; c && cd b; git a",
		'cd "$X"; git a',
		'cd sub; D=$OLDPWD; cd "$D"; git a',
	])(
		"spells a -c string's move it cannot place as unknown: %s (#7755)",
		(script) => {
			expect(read(`flock /l -c '${script}'`).at(-1)).toBe(
				"[git][a]||[- maybe]",
			);
		},
	);

	it.each([
		"cd /s; git a; (cd /t; git b); cd /u | true; git c",
		"( case x in x) cd /t;; esac ); git b",
		"case x in x) cd /t;; esac; git b",
		"cd -; git a",
		"cd /a && git x; git y",
		"cd /a && { cd /b && true; git x; }",
		"cd /a && ( (cd /x); cd /b && true; git x)",
		"true && cd /a; git x",
		"if true; then cd /a; fi; git x",
		"if c; then :; fi; cd /a; git x",
	])(
		"places each run of a -c string where the bare walk places it: %s (#7755)",
		(script) => {
			const dirs = (command: string) => {
				const out: unknown[] = [];
				walkCommands(
					parseCommand(command, {}),
					(cmd) => {
						for (const run of cmd.runs())
							out.push([run.words.join(" "), run.dirs()]);
					},
					{
						cwd: "/r",
						fallbackCwd: "/r",
						isDir: (p) => p !== "/b",
						judged: null,
					},
				);
				return out;
			};
			expect(dirs(`flock /l -c "${script}"`)).toEqual(dirs(script));
		},
	);

	it("reads an eval's export as the export written bare (#7521)", () => {
		expect(read(`flock /l -c "eval export GIT_DIR=/x; git a"`).at(-1)).toBe(
			read(`flock /l -c "export GIT_DIR=/x; git a"`).at(-1),
		);
	});

	it("exports a name alone with the value the script gave it (#4863)", () => {
		expect(
			read(`flock /l -c "export A=1; export A; gh a; B=2; export B; gh b"`),
		).toContain("[gh][b]|[A=1][B=2]|");
		expect(read(`flock /l -c "export A=1; A=3; gh a"`).at(-1)).toBe(
			"[gh][a]|[A=3]|",
		);
	});

	it("reads each export and unset in order (#4863)", () => {
		expect(
			read(
				`env -C /d flock /l -c "export A=1 B=2; gh a; unset A; gh b; export -n B; gh c"`,
			),
		).toEqual([
			"[export][A=1][B=2]||[/d always]",
			"[gh][a]|[A=1][B=2]|[/d always]",
			"[unset][A]|[A=1][B=2]|[/d always]",
			"[gh][b]|[B=2]|[/d always]",
			"[export][-n][B]|[B=2]|[/d always]",
			"[gh][c]||[/d always]",
		]);
	});

	it("hands gitWords the git push a later line runs", () => {
		const subs = one(`env -S 'flock /l -c "true\\ngit push"'`, (c) =>
			gitWords(c).map((g) => g.sub),
		);
		expect(subs).toEqual(["push"]);
	});
});

describe("findStarts (#2060)", () => {
	const starts = (command: string) =>
		one(command, (c, spans) =>
			findStarts(c.words.slice(1), spans).map((w) => literal(w, spans).text),
		);

	it.each([
		["find . -name x", ["."]],
		["find a b -type f", ["a", "b"]],
		["find -L -H -P a", ["a"]],
		["find -D tree a -print", ["a"]],
		["find -O3 a", ["a"]],
		["find -- a -print", ["a"]],
		[`find "a b" c`, ["a b", "c"]],
	])("reads %s's start points", (command, want) => {
		expect(starts(command)).toEqual(want);
	});

	it.each([
		"find",
		"find -name x",
		"find -D",
		`find "(" -name x ")"`,
		`find "\\(" -name x`,
		"find ! -name x",
		"find , -print",
		"find -- -weird",
	])("answers no start point for %s, find defaulting to .", (command) => {
		expect(starts(command)).toEqual([]);
	});

	it("stops at an expression word read through literal", () => {
		expect(starts(`find a "-name" x`)).toEqual(["a"]);
	});
});

describe("commitPathsArgs (#1727, #2022)", () => {
	const args = (command: string) =>
		one(command, (c, spans) => {
			const [r] = commitPathsArgs(c);
			return r ? r.map((w) => literal(w, spans).text) : null;
		});

	it.each([
		'node scripts/commit-paths.js -m "x" -- a.md',
		'node "$CLAUDE_PROJECT_DIR"/scripts/commit-paths.js -m "x" -- a.md',
		'nodejs commit-paths.js -m "x" -- a.md',
		'timeout 60 node scripts/commit-paths.js -m "x" -- a.md',
		'node --require ./r.js --inspect scripts/commit-paths.js -m "x" -- a.md',
	])("reads the arguments after the script in %s", (command) => {
		expect(args(command)).toEqual(["-m", "x", "--", "a.md"]);
	});

	it.each([
		`bash <<<'node scripts/commit-paths.js -m "x" -- a.md'`,
		'bash <<OUT\nnode scripts/commit-paths.js -m "x" -- a.md\nOUT',
	])(
		"reads the arguments of a commit-paths call stdin feeds to bash in %s (#6689)",
		(command) => {
			expect(args(command)).toEqual(["-m", "x", "--", "a.md"]);
		},
	);

	it.each([
		"node scripts/other.js -m x",
		"npm run commit-paths.js",
		"node -r",
		"node",
		"node --title t scripts/commit-paths.js -m x",
	])("answers nothing for %s", (command) => {
		expect(args(command)).toBeNull();
	});
});

describe("commitPathsParse (#2147, #2383)", () => {
	const parse = (argv: string) =>
		one(`node scripts/commit-paths.js ${argv}`, (c, spans) => {
			const [a] = commitPathsArgs(c);
			const r = a ? commitPathsParse(a, spans) : null;
			const read = (w: string) => literal(w, spans).text;
			return (
				r && {
					...r,
					paths: r.paths.map(read),
					patch: read(r.patch),
					message: read(r.message),
				}
			);
		});

	it("splits the message, its flag and the paths after --", () => {
		expect(parse('-m "a b" -- x.md y.md')).toEqual({
			paths: ["x.md", "y.md"],
			patch: "",
			messageFlag: "-m",
			message: "a b",
			tree: false,
		});
	});

	it("keeps a -- that is the message's value a message", () => {
		expect(parse('-m "--" -- a.md')).toMatchObject({
			message: "--",
			paths: ["a.md"],
		});
	});

	it("reads --patch, -F and --tree", () => {
		expect(parse("--tree -F msg.txt --patch own.patch")).toEqual({
			paths: [],
			patch: "own.patch",
			messageFlag: "-F",
			message: "msg.txt",
			tree: true,
		});
	});

	it.each([
		["--help", "an unknown option"],
		["-m x -m y", "a second message"],
		["-m x -F y", "a second message by the other flag"],
		["--patch a --patch b", "a second --patch"],
		["-m", "a message flag with no value"],
		["-m x a.md", "a path before any --"],
	])("refuses %s (%s)", (argv) => {
		expect(parse(argv)).toBeNull();
	});
});

describe("scanFlags", () => {
	const scan = (spec: string, ...words: string[]) => {
		const out: string[] = [];
		scanFlags(spec, words, (kind, { name, value }) => {
			out.push(`${kind}|${name}|${value}`);
		});
		return out;
	};

	it("reports a value as joined only where it shares its flag's word (#6611)", () => {
		const seen: string[] = [];
		scanFlags(
			"-F --body-file -x?",
			["--body-file=a", "-Fb", "-F=c", "-xd", "--body-file", "e", "-F", "f"],
			(_kind, { name, value, joined }) => {
				seen.push(`${name}|${value}|${joined}`);
			},
		);
		expect(seen).toEqual([
			"--body-file|a|true",
			"-F|b|true",
			"-F|c|true",
			"-x|d|true",
			"--body-file|e|false",
			"-F|f|false",
		]);
	});

	it("ends the options at --end-of-options under git's reading alone (#4008)", () => {
		const read = (gitLong?: (flag: string) => string) => {
			const seen: string[] = [];
			scanFlags(
				"",
				["-f", "--end-of-options", "--no-force", "--"],
				(kind, { name, value }) => {
					seen.push(`${kind}:${name || value}`);
				},
				gitLong,
			);
			return seen;
		};
		expect(read((flag) => flag)).toEqual([
			"flag:-f",
			"flag:--end-of-options",
			"arg:--no-force",
			"arg:--",
		]);
		expect(read()).toEqual([
			"flag:-f",
			"flag:--end-of-options",
			"flag:--no-force",
			"flag:--",
		]);
	});

	it("skips a value-taking flag's value in pairs", () => {
		expect(scan("-c --comment", "--comment", "-r", "12")).toEqual([
			"opt|--comment|-r",
			"arg||12",
		]);
	});

	it("reads a long flag's value from an = as well as from the next word", () => {
		expect(scan("--label", "--label=takes:human")).toEqual([
			"opt|--label|takes:human",
		]);
		expect(scan("--label", "--label", "takes:human")).toEqual([
			"opt|--label|takes:human",
		]);
	});

	it("reads a --flag=value whether or not the spec names that flag", () => {
		expect(scan("-c", "--strategy-option=theirs")).toEqual([
			"opt|--strategy-option|theirs",
		]);
	});

	it("reads a short flag's value attached, with or without the =", () => {
		expect(scan("-l", "-ltakes:human")).toEqual(["opt|-l|takes:human"]);
		expect(scan("-l", "-l=takes:human")).toEqual(["opt|-l|takes:human"]);
		expect(scan("-l", "-l", "takes:human")).toEqual(["opt|-l|takes:human"]);
	});

	it("walks a short-flag bundle letter by letter", () => {
		expect(scan("-s -X", "-qr")).toEqual(["flag|-q|", "flag|-r|"]);
	});

	it("lets a value-taking letter take the rest of its bundle", () => {
		expect(scan("-s -X", "-Xtheirs")).toEqual(["opt|-X|theirs"]);
		expect(scan("-s -X", "-s", "recursive")).toEqual(["opt|-s|recursive"]);
	});

	it("gives an optional-value letter its stuck value and never the next word", () => {
		expect(scan("-S?", "-Skey", "--no-verify")).toEqual([
			"opt|-S|key",
			"flag|--no-verify|",
		]);
		expect(scan("-S?", "-S", "--no-verify")).toEqual([
			"flag|-S|",
			"flag|--no-verify|",
		]);
		expect(scan("-S?", "-qShx")).toEqual(["flag|-q|", "opt|-S|hx"]);
	});

	it("keeps a leading = on an optional-value letter's value, as git does", () => {
		expect(scan("-S?", "-S=key")).toEqual(["opt|-S|=key"]);
	});

	it("reports a value-taking flag with nothing left to take", () => {
		expect(scan("--label -l", "--label")).toEqual(["dangling|--label|"]);
		expect(scan("--label -l", "-l")).toEqual(["dangling|-l|"]);
	});

	it("calls a lone - a flag, not a bare word", () => {
		expect(scan("-c", "-", "12")).toEqual(["flag|-|", "arg||12"]);
	});

	it("calls every word after a bare -- an arg, however it is spelled", () => {
		expect(scan("-m", "-m", "msg", "--", "-weird-file", "--all", "-")).toEqual([
			"opt|-m|msg",
			"flag|--|",
			"arg||-weird-file",
			"arg||--all",
			"arg||-",
		]);
	});

	it("does not end the options on a -- that is a flag's value", () => {
		expect(scan("-c --comment", "--comment", "--", "-x")).toEqual([
			"opt|--comment|--",
			"flag|-x|",
		]);
	});

	it("reports a flag that takes no value, and a bare word", () => {
		expect(scan("-c", "--ff-only", "origin", "-q")).toEqual([
			"flag|--ff-only|",
			"arg||origin",
			"flag|-q|",
		]);
	});

	it("stops where the callback returns false, and says so", () => {
		const seen: string[] = [];
		const done = scanFlags(
			"-c",
			["--title", "--help", "--label"],
			(_, { name }) => {
				seen.push(name);
				return name !== "--help";
			},
		);
		expect(seen).toEqual(["--title", "--help"]);
		expect(done).toBe(false);
	});

	it("stops inside a short-flag bundle too", () => {
		const seen: string[] = [];
		const done = scanFlags("-l", ["-qhl", "x"], (_, { name }) => {
			seen.push(name);
			return name !== "-h";
		});
		expect(seen).toEqual(["-q", "-h"]);
		expect(done).toBe(false);
	});

	it("emits nothing, and succeeds, on no arguments at all", () => {
		const seen: string[] = [];
		const done = scanFlags("-c", [], (k) => {
			seen.push(k);
		});
		expect(done).toBe(true);
		expect(seen).toEqual([]);
	});
});

describe("gitValueFlags (#302)", () => {
	it.each([
		["merge", "-m"],
		["rebase", "-x"],
		["commit", "--fixup"],
	])("gives %s's spec, %s among its value flags", (sub, flag) => {
		expect(` ${gitValueFlags(sub)} `).toContain(` ${flag} `);
	});

	it("reads rebase's -m as --merge, taking nothing", () => {
		expect(` ${gitValueFlags("rebase")} `).not.toContain(" -m ");
	});

	it("marks -S optional-value under merge and rebase", () => {
		expect(gitValueFlags("merge")).toContain("-S?");
		expect(gitValueFlags("rebase")).toContain("-r?");
	});

	it("answers nothing for another subcommand", () => {
		expect(gitValueFlags("push")).toBe("");
	});
});

describe("literal and literalPlaces (#6786)", () => {
	it.each([
		["a.b/c,d:e=f@g%h+i-j", "a.b/c,d:e=f@g%h+i-j", true, "a.b/c,d:e=f@g%h+i-j"],
		["~x", "~x", false, ""],
		["a{b,c}", "a{b,c}", false, "a"],
		["a*b", "a*b", true, "a*b"],
		["a\\b", "ab", true, "ab"],
		["pre$x", "pre$x", false, "pre"],
		["x=~/y", "x=~/y", false, "x="],
	])("reads %j as text %j, known %s, head %j", (word, text, known, head) => {
		expect(literal(word, [])).toEqual({ text, known, head });
	});

	it("places each kept character at its typed offsets across an escape and a quoted span", () => {
		const { segments, spans } = parseCommand(String.raw`echo a\bc"d\$e"f`, {});
		const word = String(segments[0]).split(" ")[1] ?? "";
		expect(literalPlaces(word, spans)).toEqual({
			text: "abcd$ef",
			places: [
				[0, 1],
				[1, 3],
				[3, 4],
				[5, 6],
				[6, 8],
				[8, 9],
				[10, 11],
			],
		});
	});
});

describe("redirectOperatorAt", () => {
	it.each([
		["&>>x", "&>>"],
		["&>x", "&>"],
		[">>x", ">>"],
		[">|x", ">|"],
		[">&2", ">&"],
		["<<<x", "<<<"],
		["<<-EOF", "<<-"],
		["<<EOF", "<<"],
		["<>x", "<>"],
		["<&0", "<&"],
		[">x", ">"],
		["<x", "<"],
	])("reads %s as the whole operator %s", (text, op) => {
		expect(redirectOperatorAt(text)).toBe(op);
	});

	it("reads no operator from text no redirect opens", () => {
		expect(redirectOperatorAt("&x")).toBeUndefined();
	});
});
