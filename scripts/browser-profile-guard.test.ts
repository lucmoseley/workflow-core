// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ACCOUNT,
	CHROME,
	HOOK,
	OPENER,
	OPENER_OFF,
	readReasonFor,
	tree,
	verdict,
} from "./browser-profile-guard-testkit.ts";

describe("words that do not run are allowed (#1547)", () => {
	it.each([
		[
			"a heredoc body naming every opener",
			[
				"cat > cases.txt <<'EOF'",
				"xdg-open https://x",
				"wslview https://x",
				"explorer.exe https://x",
				"cmd.exe /c start https://x",
				"powershell.exe Start-Process https://x",
				"rundll32 url.dll,FileProtocolHandler https://x",
				"chrome.exe https://x",
				"claude auth login",
				"gh auth login --web",
				"npm login",
				"EOF",
			].join("\n"),
		],
		["an echo naming the login command", 'echo "run claude auth login"'],
		[
			"a jq --arg holding an opener",
			"jq -n --arg x 'explorer.exe https://x' '{a: $x}'",
		],
		[
			"a heredoc inside a quoted $(…)",
			"gh issue comment 1 --body \"$(cat <<'EOF'\nUse claude auth login.\nEOF\n)\"",
		],
		["a commit message", "git commit -m 'never bare chrome.exe'"],
		["a comment", "# chrome.exe https://x\nls"],
		[
			"a heredoc fed to a script, not to an interpreter",
			"node scripts/file-issue.js --body-file - <<'EOF'\nnpm login\nEOF",
		],
	])("%s", (_, command) => {
		expect(verdict(command)).toBe("allow");
	});
});

describe("#8524: a command that only reads chrome.exe's name opens no page", () => {
	it.each([
		"grep -rn -- '--profile-directory' scripts | grep chrome.exe",
		"rg chrome.exe docs | head",
		"tasklist.exe | grep -i chrome.exe",
		`ls ${CHROME}`,
	])("allows %s", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		`ls; ${CHROME} https://x`,
		`grep -q x f && ${CHROME} https://x`,
		`grep "$(${CHROME} https://x)" f`,
	])("refuses the launch beside one: %s", (command) => {
		expect(verdict(command)).toBe("chrome");
	});
});

describe("every opener refused before #1547 is still refused", () => {
	it.each([
		["chrome", "chrome.exe https://x"],
		["chrome", `${CHROME} https://x`],
		["chrome", `${CHROME} --profile-directory="Profile 1" "https://x"`],
		["chrome", `timeout 5 ${CHROME} https://x`],
		["chrome", `if true; then ${CHROME} https://x; fi`],
		["default-browser", "xdg-open https://x"],
		["default-browser", "ls; wslview https://x"],
		["default-browser", "/usr/bin/xdg-open https://x"],
		["default-browser", "explorer.exe https://x"],
		["default-browser", 'explorer.exe "https://x"'],
		["default-browser", "cmd.exe /c start https://x"],
		["default-browser", 'cmd.exe /c start "" "https://x"'],
		["default-browser", "powershell.exe Start-Process https://x"],
		[
			"default-browser",
			"powershell.exe -Command \"Start-Process 'https://x'\"",
		],
		["default-browser", "rundll32.exe url.dll,FileProtocolHandler https://x"],
		["login-tool", "claude auth login"],
		["login-tool", "claude.exe auth login --claudeai"],
		["login-tool", '"/mnt/c/x/claude.exe" auth login'],
		["login-tool", "gh auth login --web"],
		["login-tool", "npm login"],
		["login-tool", "sudo npm login"],
	])("%s: %s", (want, command) => {
		expect(verdict(command)).toBe(want);
	});
});

describe("a string that is itself run is read inside", () => {
	it.each([
		["login-tool", "bash -c 'claude auth login'"],
		["default-browser", "bash -lc \"explorer.exe 'https://x'\""],
		["default-browser", "echo $(explorer.exe https://x)"],
		["default-browser", 'echo "$(explorer.exe https://x)"'],
		["login-tool", "echo `npm login`"],
		["login-tool", "eval 'npm login'"],
		["default-browser", "bash <<'EOF'\nexplorer.exe https://x\nEOF"],
		["default-browser", "cat <<'EOF' | sh\nexplorer.exe https://x\nEOF"],
		["login-tool", "cat <<EOF\n$(npm login)\nEOF"],
		[
			"default-browser",
			"python3 - <<'EOF'\nimport os; os.system('explorer.exe https://x')\nEOF",
		],
		[
			"default-browser",
			'node -e \'require("child_process").execSync("cmd.exe /c start https://x")\'',
		],
	])("%s: %s", (want, command) => {
		expect(verdict(command)).toBe(want);
	});
});

describe("openers hidden from the first scan are refused (#1547 review)", () => {
	it.each([
		["chrome", `chrome=${CHROME}; "$chrome" https://x`],
		["chrome", `sudo -u someone ${CHROME} https://x`],
		["chrome", `setsid ${CHROME} https://x`],
		["chrome", `find . -name x -exec ${CHROME} https://x \\;`],
		[
			"default-browser",
			"bash -c \"$(cat <<'EOF'\nxdg-open https://x\nEOF\n)\"",
		],
		["default-browser", "eval \"$(cat <<'EOF'\nxdg-open https://x\nEOF\n)\""],
		[
			"default-browser",
			"powershell.exe -Command - <<'EOF'\nStart-Process https://x\nEOF",
		],
		["login-tool", 'script -qc "claude auth login" /dev/null'],
		[
			"default-browser",
			"cat <<'EOF' > o.sh\nxdg-open https://x\nEOF\nbash o.sh",
		],
		[
			"login-tool",
			"cat > o.sh <<'EOF'\nnpm login\nEOF\nchmod +x o.sh && ./o.sh",
		],
	])("%s: %s", (want, command) => {
		expect(verdict(command)).toBe(want);
	});

	it.each([
		"timeout 5 ./o.sh",
		"FOO=1 ./o.sh",
		"env FOO=1 ./o.sh",
		"echo `./o.sh`",
		">log ./o.sh",
		"sudo -u root ./o.sh",
		"watch ./o.sh",
	])("refuses a written file run as %s", (launch) => {
		expect(verdict(`cat > o.sh <<'EOF'\nnpm login\nEOF\n${launch}`)).toBe(
			"login-tool",
		);
	});

	it("allows a heredoc written to a file the command never runs", () => {
		expect(
			verdict("cat > notes.md <<'EOF'\nnpm login\nEOF\ngit add notes.md"),
		).toBe("allow");
	});

	it("allows a written file passed to a script as data (#1986)", () => {
		expect(
			verdict(
				"cat > .claude/tmp/x.md <<'EOF'\nnever bare chrome.exe https://x\nEOF\nnode scripts/resolve-ticket.js 1 --comment-file .claude/tmp/x.md",
			),
		).toBe("allow");
	});
});

describe("another language's string naming chrome.exe opens nothing (#6129)", () => {
	it.each([
		[
			"allows a WMI process filter run through PowerShell",
			'powershell.exe -Command "Get-CimInstance Win32_Process -Filter \\"name=\'chrome.exe\'\\" | Select-Object ProcessId"',
		],
		[
			"allows a process listing run through cmd",
			'cmd.exe /c "tasklist | findstr chrome.exe"',
		],
		[
			"allows a python heredoc that edits a file naming it",
			"python3 - <<'EOF'\ns = open('a.js').read().replace(\"'chrome.exe'\", \"'x'\")\nEOF",
		],
		[
			"allows a name that only ends in chrome.exe",
			"python3 - <<'EOF'\nprint('no-chrome.exe https://x')\nEOF",
		],
		[
			"allows a node -e string that prints it",
			"node -e 'console.log(\"chrome.exe\")'",
		],
	])("%s", (_, command) => {
		expect(verdict(command)).toBe("allow");
	});

	it.each([
		'powershell.exe -Command "Start-Process chrome.exe https://x"',
		'powershell.exe -Command "Start-Process chrome.exe www.example.com"',
		'powershell.exe -Command "Start-Process chrome.exe -ArgumentList $env:U"',
		'powershell.exe -Command "chrome.exe example.com"',
		"powershell.exe -Command - <<'EOF'\nStart-Process chrome.exe https://x\nEOF",
		"python3 -c \"import subprocess; subprocess.run(['/mnt/c/x/chrome.exe', 'example.com'])\"",
		"python3 - <<'EOF'\nimport subprocess\nCHROME = '/mnt/c/x/chrome.exe'\nsubprocess.run([CHROME, 'https://x'])\nEOF",
		'python3 -c "$(chrome.exe --new-window)"',
		'node -e "x" "$(chrome.exe)"',
		"bash -c 'chrome.exe'",
	])("refuses one that launches it: %s", (command) => {
		expect(verdict(command)).toBe("chrome");
	});
});

describe("each refusal names its fix", () => {
	it.each(["chrome.exe https://x", "xdg-open https://x", "npm login"])(
		"names the opener's command and the profile: %s",
		(command) => {
			expect(readReasonFor(command)).toContain(
				`Open it with: ${OPENER} 'Profile 1' '<url>'`,
			);
		},
	);

	it("a copy outside the checkout names the opener's place in words", () => {
		const hooks = tree({});
		const copy = path.join(hooks, "browser-profile-guard.sh");
		fs.copyFileSync(HOOK, copy);
		fs.mkdirSync(path.join(hooks, "lib"));
		fs.copyFileSync(
			path.join(__dirname, "lib/config-dir.sh"),
			path.join(hooks, "lib/config-dir.sh"),
		);
		const r = spawnSync("bash", [copy], {
			input: JSON.stringify({ tool_input: { command: "npm login" } }),
			encoding: "utf8",
			timeout: 10_000,
		});
		expect(r.stdout).toContain(
			"node <the workflow-core checkout>/scripts/open-in-chrome.mts",
		);
	});

	it.each(["chrome.exe https://x", "xdg-open https://x", "npm login"])(
		"names the derived profile and its account, and no other address: %s",
		(command) => {
			const reason = readReasonFor(command);
			expect(reason).toContain(`signed in to ${ACCOUNT}`);
			expect(reason.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)).toEqual([ACCOUNT]);
		},
	);

	it.each(["chrome.exe https://x", "xdg-open https://x", "npm login"])(
		"carries no account map and no machine path: %s",
		(command) => {
			const reason = readReasonFor(command);
			expect(reason).not.toContain("machine-facts.md");
			expect(reason).not.toContain("~/");
			expect(reason).not.toMatch(/\.claude\d/);
			expect(reason).toContain(
				"the machine note the `browser-ladder` skill names",
			);
		},
	);

	it("a login tool is told the opener-disabling prefix, and the one command of a Claude login", () => {
		expect(readReasonFor("npm login")).toContain(OPENER_OFF);
		expect(readReasonFor("claude auth login")).toContain(
			"claude-sign-in.mts --config-dir <dir> --account <email>",
		);
	});
});

describe("the sanctioned forms pass", () => {
	it("the opener, and the Claude sign-in", () => {
		expect(verdict(`${OPENER} "Profile 1" "https://x"`)).toBe("allow");
		expect(
			verdict(
				"node scripts/claude-sign-in.mts --config-dir ~/.claude2 --account a@b.c",
			),
		).toBe("allow");
	});

	it("a login tool with its opener disabled", () => {
		expect(
			verdict(`${OPENER_OFF} claude.exe auth login --claudeai --email a@b.c`),
		).toBe("allow");
	});
});

describe("malformed input ends", () => {
	it.each([
		'echo "unterminated npm login',
		"echo 'unterminated npm login",
		"cat <<EOF\nnever closed npm login",
		"echo $(unclosed npm login",
		"echo `unclosed npm login",
	])("returns a verdict for %s", (command) => {
		expect(["allow", "login-tool"]).toContain(verdict(command));
	});
});
