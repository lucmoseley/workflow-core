import fs from "node:fs";

const pipes = process.argv[2];
while (true) {
	const { fn, args } = JSON.parse(fs.readFileSync(`${pipes}.ask`, "utf8"));
	let answer = "ok";
	try {
		if (fn !== "end") fs[`${fn}Sync`](...args);
	} catch (e) {
		answer = e.code ?? String(e);
	}
	fs.writeFileSync(`${pipes}.answer`, answer);
	if (fn === "end") break;
}
