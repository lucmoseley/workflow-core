import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { at, ensureHome } from "./home.mjs";

ensureHome();
const deb = at("vendor", "deb");
fs.mkdirSync(deb, { recursive: true });
execFileSync("apt-get", ["download", "socat", "libwrap0"], {
	cwd: deb,
	stdio: "inherit",
});
for (const f of fs.readdirSync(deb).filter((x) => x.endsWith(".deb")))
	execFileSync("dpkg", ["-x", f, at("vendor", "socat")], { cwd: deb });
