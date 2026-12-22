import { fenceRun, isFenceClose } from "./markdown-fence.mts";

export interface Paste {
	text: string;
	opening: string;
}

interface Fence {
	fence: string;
	body: string[];
}

function asPaste(body: string): Paste | null {
	const lead = body.match(/^\s*!/);
	if (!lead) return null;
	const text = body.slice(lead[0].length);
	return { text, opening: `!${text.trim().split("\n")[0]}` };
}

export function parseCodeBodies(message: string): string[] {
	const { bodies, prose } = fencedBodies(message);
	return [...bodies, ...spanBodies(prose)];
}

export const parsePastes = (message: string): Paste[] =>
	parseCodeBodies(message).flatMap((body) => asPaste(body) ?? []);

function fencedBodies(message: string): { bodies: string[]; prose: string } {
	const bodies: string[] = [];
	const rest: string[] = [];
	let block: Fence | null = null;
	const shut = (b: Fence) => {
		bodies.push(b.body.join("\n"));
		rest.push("");
	};
	for (const line of message.split("\n")) {
		if (block) {
			if (isFenceClose(block.fence, line)) {
				shut(block);
				block = null;
			} else block.body.push(line);
			continue;
		}
		const open = fenceRun(line);
		if (open) block = { fence: open, body: [] };
		else rest.push(line);
	}
	if (block) shut(block);
	return { bodies, prose: rest.join("\n") };
}

function spanBodies(prose: string): string[] {
	const out: string[] = [];
	const run = /`+/g;
	for (let m = run.exec(prose); m; m = run.exec(prose)) {
		const ticks = m[0];
		const start = m.index + ticks.length;
		const closer = new RegExp(`(?<!\`)${ticks}(?!\`)`, "g");
		closer.lastIndex = start;
		const end = closer.exec(prose);
		if (!end) continue;
		let body = prose.slice(start, end.index).replace(/\n/g, " ");
		if (/^ +[^ ].* $/s.test(body)) body = body.slice(1, -1);
		out.push(body);
		run.lastIndex = end.index + ticks.length;
	}
	return out;
}
