const mode = process.argv[2];
if (mode === "rare") require("./call-cost-rare.js");
if (mode === "fail") process.exitCode = 3;
if (mode === "noisy") process.stderr.write("stray\n");
if (mode === "throw") throw new Error("boom");
if (mode === "escaped" || mode === "shell-option") {
	const childProcess = require("node:child_process");
	const { shellQuote } = require("../sh-quote.mts");
	const titled = `${shellQuote(process.execPath)} --title=my\\ title -e 0`;
	if (mode === "escaped") childProcess.execSync(titled, { stdio: "ignore" });
	else childProcess.spawnSync(titled, { shell: true, stdio: "ignore" });
}
