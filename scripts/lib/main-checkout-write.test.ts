// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";

let at: { main: string; worktree: string };

freshSandbox((sb) => {
	at = splitCheckout(path.join(sb.dir, "split"));
	fs.writeFileSync(path.join(at.main, ".gitignore"), ".claude/\n");
});

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, stdio: "pipe" });

const run = (
	name: string,
	tool: string,
	input: Record<string, unknown>,
	from: { worktree?: string; cwd?: string } = { worktree: at.worktree },
) =>
	runCore(name, buildToolCall(tool, input), { root: at.main, ...from }).output
		?.permissionDecisionReason ?? null;

const refusal = (
	tool: string,
	input: Record<string, unknown>,
	from?: { worktree?: string; cwd?: string },
) => run("guard-main-checkout-write", tool, input, from);

const edit = (file: string) =>
	refusal("Edit", { file_path: file, old_string: "a", new_string: "b" });

describe("a cut-over main checkout refuses writes to its tree (#4248)", () => {
	it("refuses an Edit of a tracked main-checkout file, naming the worktree's copy", () => {
		const reason = edit(path.join(at.main, "a.md"));
		expect(reason).toContain("writes a.md in the main checkout");
		expect(reason).toContain(path.join(at.worktree, "a.md"));
	});

	it("allows the same Edit in the session's worktree", () => {
		expect(edit(path.join(at.worktree, "a.md"))).toBeNull();
	});

	it("refuses a Write of a new file git would not ignore", () => {
		expect(
			refusal("Write", {
				file_path: path.join(at.main, "docs", "new.md"),
				content: "x",
			}),
		).toContain("writes docs/new.md in the main checkout");
	});

	it("allows a Write into a gitignored store under it", () => {
		expect(
			refusal("Write", {
				file_path: path.join(at.main, ".claude", "tmp", "x.json"),
				content: "{}",
			}),
		).toBeNull();
	});

	it("refuses a Bash redirect into a tracked file, and one reached through a cd", () => {
		expect(
			refusal("Bash", { command: `echo x > ${path.join(at.main, "a.md")}` }),
		).toContain("writes a.md");
		expect(
			refusal("Bash", { command: `cd ${at.main} && echo x | tee a.md` }),
		).toContain("writes a.md");
	});

	it("refuses a git write there and allows a read", () => {
		expect(
			refusal("Bash", { command: `git -C ${at.main} commit -m x` }),
		).toContain("writes the main checkout's index, HEAD or files");
		expect(refusal("Bash", { command: `git -C ${at.main} status` })).toBeNull();
		expect(
			refusal("Bash", { command: `git -C ${at.main} stash list` }),
		).toBeNull();
	});

	it.each([
		"timeout 5 git restore a.md",
		"nice git checkout -- a.md",
		"sudo git reset --hard",
		"env git commit -m x",
		"nohup git stash",
		"xargs git rm a.md",
	])("refuses a git write behind a wrapper: `%s` (#7799)", (command) => {
		expect(
			refusal("Bash", { command }, { worktree: at.worktree, cwd: at.main }),
		).toContain("writes the main checkout's index, HEAD or files");
	});

	it.each([
		"timeout 5 git -C <main> commit -m x",
		"env -C <main> git restore a.md",
	])(
		"refuses a wrapped git write a worktree session aims at the main checkout: `%s` (#7799)",
		(command) => {
			expect(
				refusal("Bash", { command: command.replace("<main>", at.main) }),
			).toContain("writes the main checkout's index, HEAD or files");
		},
	);

	it("lets a wrapped git write a worktree session aims at its own worktree through (#7799)", () => {
		expect(
			refusal("Bash", { command: `env -C ${at.worktree} git add a.md` }),
		).toBeNull();
	});

	it("lets a wrapped restore to HEAD or a wrapped read through (#7799)", () => {
		const from = { worktree: at.worktree, cwd: at.main };
		expect(
			refusal("Bash", { command: "timeout 5 git restore -s HEAD a.md" }, from),
		).toBeNull();
		expect(refusal("Bash", { command: "nice git status" }, from)).toBeNull();
	});

	it("sends a session whose cwd is the main checkout to its own worktree, or the cut", () => {
		const reason = refusal(
			"Bash",
			{ command: `git -C ${at.main} reset --hard` },
			{ cwd: at.main },
		);
		expect(reason).toContain(
			`\`cd\` into your own worktree under ${path.join(at.main, ".claude", "worktrees")}/ where you have one`,
		);
		expect(reason).toContain("session-checkout.js cut <session-name>");
	});

	it("names the worktree to a session in one, whatever tree `-C` names", () => {
		expect(
			refusal("Bash", { command: `git -C ${at.main} reset --hard` }),
		).toContain(`as \`git -C ${at.worktree} …\``);
	});

	it("leaves the branch move to this core, the pin standing down", () => {
		const command = `git -C ${at.main} checkout -b x`;
		expect(run("guard-branch", "Bash", { command })).toBeNull();
		expect(refusal("Bash", { command })).toContain(
			"writes the main checkout's index, HEAD or files",
		);
	});
});

describe("taking a tracked main-checkout file back to HEAD is allowed (#4449)", () => {
	beforeEach(() => {
		fs.mkdirSync(path.join(at.main, "sub"), { recursive: true });
	});

	it.each([
		"restore --source=HEAD --staged --worktree -- a.md",
		"restore --source HEAD a.md",
		"restore -s HEAD a.md",
		"restore -WsHEAD a.md",
		"restore -s @ -- a.md b.md",
		"checkout HEAD -- a.md",
	])("allows `git %s`", (args) => {
		expect(
			refusal("Bash", { command: `git -C ${at.main} ${args}` }),
		).toBeNull();
	});

	it.each([
		"restore --source=landing a.md",
		"restore -s landing a.md",
		"restore -Ws landing a.md",
		"restore --staged",
		"checkout landing -- a.md",
		"checkout landing",
		"checkout --",
		"restore a.md",
		"restore -- a.md",
		"checkout -- a.md",
		"restore --source=HEAD .",
		"restore --source=HEAD -- sub",
		"restore --source=HEAD -- '*.md'",
		"restore --source=HEAD -- :/a.md",
		"checkout HEAD -- .",
	])(
		"still refuses `git %s`, which names no file by name to take back to HEAD",
		(args) => {
			expect(
				refusal("Bash", { command: `git -C ${at.main} ${args}` }),
			).toContain("writes the main checkout's index, HEAD or files");
		},
	);

	it("reads the restore the same from a main-checkout cwd as through -C (#7678)", () => {
		const from = { worktree: at.worktree, cwd: at.main };
		expect(
			refusal("Bash", { command: "git restore --source=HEAD -- a.md" }, from),
		).toBeNull();
		expect(refusal("Bash", { command: "git restore -- a.md" }, from)).toContain(
			"writes the main checkout's index, HEAD or files",
		);
	});

	it("names that restore in an edit's refusal", () => {
		expect(edit(path.join(at.main, "a.md"))).toContain(
			`git -C ${at.main} restore --source=HEAD --staged --worktree -- a.md`,
		);
	});
});

describe("an interpreter on no script file, run from the main checkout, is refused (#4469)", () => {
	const fromMain = (command: string) =>
		refusal("Bash", { command }, { cwd: at.main });
	const Refused = "runs an interpreter on a program that is no file";

	it("refuses a heredoc-fed python3 whose cwd is the main checkout", () => {
		const reason = fromMain(
			"python3 - <<'EOF'\nopen('a.md','w').write('x')\nEOF",
		);
		expect(reason).toContain(`${Refused}, in the main checkout`);
		expect(reason).toContain("`cd` into your own worktree");
	});

	it("refuses every inline, stdin and flag spelling there", () => {
		for (const command of [
			`node -e "require('fs').writeFileSync('a.md','x')"`,
			"node - <<'EOF'\nx\nEOF",
			`python3 -c "open('a.md','w').write('x')"`,
			`python3 -uc "open('a.md','w')"`,
			`python3 -W ignore -c "open('a.md','w')"`,
			"node -r ./scripts/x.js -e 'x'",
			"bash +o pipefail -c 'x'",
			"perl -e 'x'",
			"python3 <<< 'x'",
			`echo "open('a.md','w')" | python3 -`,
			"cat x.py | python3",
			"python3 < x.py",
			"python3 -m x",
			`bash -c "echo x > a.md"`,
			"sh <<'EOF'\nx\nEOF",
		])
			expect(fromMain(command), command).toContain(Refused);
	});

	it("refuses one behind a wrapper, in a subshell or a substitution", () => {
		for (const command of [
			`env FOO=1 python3 -c 'x'`,
			`timeout 5 python3 -c 'x'`,
			`nohup node -e 'x'`,
			`(python3 -c 'x')`,
			`echo $(python3 -c 'x')`,
		])
			expect(fromMain(command), command).toContain(Refused);
	});

	it("allows a shell's --version or --help, which runs no program, where bash -c is refused", () => {
		for (const command of [
			"bash --version",
			"sh --help",
			"echo x | bash --version",
		])
			expect(fromMain(command), command).toBeNull();
	});

	it("refuses one a session in its worktree reaches through `cd`", () => {
		const reason = refusal("Bash", {
			command: `cd ${at.main} && python3 - <<'EOF'\nopen('a.md','w')\nEOF`,
		});
		expect(reason).toContain(`${Refused}, in the main checkout`);
		expect(reason).toContain(`Your session's worktree is ${at.worktree}`);
	});

	it("refuses one a session in its worktree reaches through a launcher's directory (#4869)", () => {
		for (const command of [
			`env -C ${at.main} python3 -c 'x'`,
			`sudo -D ${at.main} node -e 'x'`,
			`flock /l -c "cd ${at.main}; python3 -c 'x'"`,
			`flock /l -c "cd ${at.main} && node -e 'x'"`,
		])
			expect(refusal("Bash", { command }), command).toContain(
				`${Refused}, in the main checkout`,
			);
	});

	it("allows one a launcher moves out of the main checkout, or to a directory it cannot read", () => {
		for (const command of [
			`env -C ${at.worktree} python3 -c 'x'`,
			`flock /l -c "cd ${at.worktree}; python3 -c 'x'"`,
			`env -C $UNSET python3 -c 'x'`,
			`env -C ~ python3 -c 'x'`,
		])
			expect(fromMain(command), command).toBeNull();
	});

	it("refuses one a cd may have left in the main checkout (#4980)", () => {
		for (const command of [
			`cd /nonexistent; python3 -c 'x'`,
			`false && cd ${at.worktree}; python3 -c 'x'`,
			`flock /l -c "cd /nonexistent; python3 -c 'x'"`,
			`flock /l -c "false && cd ${at.worktree}; python3 -c 'x'"`,
		])
			expect(fromMain(command), command).toContain(
				`${Refused}, in the main checkout`,
			);
	});

	it("refuses one a later cd moves from where a failed cd left it (#4980)", () => {
		const back = path.relative(at.worktree, at.main);
		const command = `cd /nonexistent/a; cd ${back}; python3 -c 'x'`;
		expect(refusal("Bash", { command })).toContain(
			`${Refused}, in the main checkout`,
		);
	});

	it("allows one a cd surely moved out, or chains it off (#4980)", () => {
		for (const command of [
			`cd ${at.worktree}; python3 -c 'x'`,
			`cd /nonexistent && python3 -c 'x'`,
			`flock /l -c "cd /nonexistent && python3 -c 'x'"`,
		])
			expect(fromMain(command), command).toBeNull();
	});

	it("takes a launcher's quoted directory as written, expanding nothing (#4869)", () => {
		expect(fromMain(`env -C '~' python3 -c 'x'`)).toContain(
			`${Refused}, in the main checkout, at ~`,
		);
	});

	it("allows it in the session's worktree, and in a gitignored store", () => {
		expect(
			refusal("Bash", { command: "python3 - <<'EOF'\nprint(1)\nEOF" }),
		).toBeNull();
		const store = path.join(at.main, ".claude", "tmp");
		fs.mkdirSync(store, { recursive: true });
		expect(
			refusal("Bash", { command: `python3 -c 'print(1)'` }, { cwd: store }),
		).toBeNull();
	});

	it("allows a script file run there, fed a heredoc or not", () => {
		fs.mkdirSync(path.join(at.main, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(at.main, "scripts", "x.js"), "");
		expect(fromMain("node scripts/x.js cut s")).toBeNull();
		expect(fromMain("node -r ./scripts/x.js scripts/x.js")).toBeNull();
		expect(fromMain("node scripts/x.js <<'EOF'\ndata\nEOF")).toBeNull();
	});
});

describe("before the cutover, it refuses a worktree session alone (#4697)", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);

	const beforeCutover = () =>
		git(at.main, "config", "branch.main.merge", "refs/heads/landing");

	it("refuses an Edit of the main checkout from the worktree while its main tracks landing", () => {
		beforeCutover();
		const reason = edit(path.join(at.main, "a.md"));
		expect(reason).toContain("unclaimed and unledgered");
		expect(reason).toContain(path.join(at.worktree, "a.md"));
		expect(reason).not.toContain("levelling step");
	});

	it("refuses a Bash write and a git write from the worktree", () => {
		beforeCutover();
		expect(
			refusal("Bash", { command: `cd ${at.main} && echo x > a.md` }),
		).toContain("unclaimed and unledgered");
		expect(
			refusal("Bash", { command: `git -C ${at.main} commit -m x` }),
		).toContain(`as \`git -C ${at.worktree} …\``);
	});

	it("allows the worktree's own files and a gitignored store", () => {
		beforeCutover();
		expect(edit(path.join(at.worktree, "a.md"))).toBeNull();
		expect(
			refusal("Write", {
				file_path: path.join(at.main, ".claude", "tmp", "x.json"),
				content: "{}",
			}),
		).toBeNull();
	});

	it("refuses from a worktree nested under the main checkout, and allows its own files", () => {
		beforeCutover();
		const nested = path.join(at.main, ".claude", "worktrees", "w1");
		git(at.main, "worktree", "add", "--detach", nested);
		const from = { worktree: fs.realpathSync(nested) };
		expect(
			refusal(
				"Edit",
				{
					file_path: path.join(at.main, "a.md"),
					old_string: "a",
					new_string: "b",
				},
				from,
			),
		).toContain("unclaimed and unledgered");
		expect(
			refusal(
				"Edit",
				{
					file_path: path.join(nested, "a.md"),
					old_string: "a",
					new_string: "b",
				},
				from,
			),
		).toBeNull();
	});

	it("allows a session whose cwd is another repository", () => {
		beforeCutover();
		const other = emptyRepo.instantiate(
			path.join(path.dirname(at.main), "other"),
		);
		expect(
			refusal("Bash", { command: `echo x > ${at.main}/a.md` }, { cwd: other }),
		).toBeNull();
	});

	it("allows a session whose cwd is the main checkout to write there", () => {
		beforeCutover();
		expect(
			refusal(
				"Edit",
				{
					file_path: path.join(at.main, "a.md"),
					old_string: "a",
					new_string: "b",
				},
				{ cwd: at.main },
			),
		).toBeNull();
		expect(
			refusal("Bash", { command: "echo x > a.md" }, { cwd: at.main }),
		).toBeNull();
	});
});
