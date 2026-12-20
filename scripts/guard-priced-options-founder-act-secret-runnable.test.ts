// @vitest-environment node

import { describe, expect, it } from "vitest";
import { box, GUARD, round, stop } from "./lib/founder-act-testkit.ts";
import { readStopGuardBlockWithin } from "./lib/stop-guard-testkit.ts";

describe("whether a write-secret line can run as given (#2612)", () => {
	const bangRefused =
		"a secret's line goes in a normal terminal, never after `!`";
	const secretRefused = "supply a credential in a question option";

	it.each([
		[
			"a `!` span just before it",
			"Paste the token after typing `!`: `node scripts/write-secret.js FOO`",
		],
		[
			"a bare `!` just before it",
			"In the prompt box type ! `node scripts/write-secret.js FOO` and paste the token.",
		],
		[
			"a bare mention beside the `!` line",
			"Paste the token at its prompt: `! node scripts/write-secret.js FOO` (`write-secret.js` hides typing)",
		],
		[
			"an emphasised `!` just before it",
			"Paste the token after typing **`!`**: `node scripts/write-secret.js FOO`",
		],
		[
			"a negation in the sentence that does not govern the `!`",
			"Do not wait: type `!`: `node scripts/write-secret.js FOO`, then paste the token.",
		],
		[
			"a `!` span and “then” just before it",
			"Type `!` then `node scripts/write-secret.js FOO` and paste the token.",
		],
		[
			"a `!` span and “followed by” just before it",
			"Type `!` followed by `node scripts/write-secret.js FOO` and paste the token.",
		],
		[
			"a quoted `!` and an en dash just before it",
			'Type "!" – `node scripts/write-secret.js FOO` and paste the token.',
		],
		[
			"a `!` beside a route that is broken too",
			"Paste the token after typing `!`: `echo $K | node scripts/write-secret.js FOO`",
		],
		[
			"a `!` before a broken route beside a runnable one",
			"Paste the token at the prompt `cd /srv && node scripts/write-secret.js FOO` opens. If it hangs, after `!`: `echo sk | node scripts/write-secret.js FOO`",
		],
	])("is no route with %s, and the refusal says why", (_l, message) => {
		const text = stop(message);
		expect(text).toContain(bangRefused);
		expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
	});

	it.each([
		"Paste the token, then run `echo $KEY | node scripts/write-secret.js X`.",
		"Paste the token into k.txt, then run `node scripts/write-secret.js X < k.txt`.",
		"Paste the token, then run `node scripts/write-secret.js X <<< $KEY`.",
		"Paste the token into k.txt, then run `< k.txt node scripts/write-secret.js X`.",
		"Paste the token at the prompt, then run:\n\n```\nread -s KEY; echo $KEY |\n  node scripts/write-secret.js X\n```",
		'Paste the token, then run `printf %s "$KEY" | (cd /srv && node scripts/write-secret.js X)`.',
		"Paste the token into k.txt, then run `exec < k.txt; node scripts/write-secret.js X`.",
		"Paste the token into k.txt, then run `node scripts/write-secret.js X 2>&1 < k.txt`.",
		"Paste the token in place of hf_x, then run `HF_TOKEN=hf_x node scripts/write-secret.js HF_TOKEN`.",
		"Paste the token, then run `node scripts/write-secret.js HF_TOKEN && export HF_TOKEN=hf_x`.",
		"Paste the token, then run `echo hf\\'| node scripts/write-secret.js HF_TOKEN`.",
		"Paste the token at the prompt, then run:\n\n```\nnode scripts/write-secret.js A\necho hf | node scripts/write-secret.js B\n```",
		"Paste the token at the prompt `node --require=./x.js scripts/write-secret.js X` opens.",
		"Paste the token at the prompt, then run:\n\n```\nnode scripts/write-secret.js HF_TOKEN  # hides typing\necho hf >> notes.txt\n```",
		"Paste the token at the prompt, then run:\n\n```\n# first &&\necho hf | tee k.txt\nnode scripts/write-secret.js HF_TOKEN\n```",
		"Paste the token at the prompt `cd /srv/host && node scripts/write-secret.js X` opens; if it hangs, run `echo hf | node scripts/write-secret.js X`.",
		"Paste the token at the prompt `cd /srv/host && node scripts/write-secret.js X` opens; if it hangs, run `echo hf | scripts/write-secret.js X`.",
		"Paste the token at the prompt `node -e'process.stdin.pipe(process.stdout)//'write-secret.js X` opens.",
		"Paste the token at the prompt `node --require=./write-secret.js X` opens.",
		"Paste the token at the prompt `node fake'write-secret.js' X` opens.",
	])(
		"is no route with anything beside the route command, blaming no `!`: %s",
		(message) => {
			const text = stop(message);
			expect(text).toContain("This turn's prose has the founder supply");
			expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
			expect(text).not.toContain(bangRefused);
		},
	);

	it.each([
		"Paste the token at the prompt `write-secret.js` opens.",
		"Paste the token at the prompt `node scripts/write-secret.js` opens.",
		"Paste the token at the prompt `node scripts/write-secret.js HF-TOKEN` opens.",
		"Run `node scripts/write-secret.js HF_TOKEN hf_PASTE_HERE`, then paste the token in place of hf_PASTE_HERE.",
		"Paste the token at the prompt `scripts/write-secret.js HF_TOKEN` opens.",
		'Paste the token at the prompt `node "$(cat dir.txt)/write-secret.js" X` opens.',
	])(
		"is no route in an option that is not the route command alone: %s",
		(a) => {
			const text = stop(round(a));
			expect(text).toContain(secretRefused);
			expect(text).not.toContain(bangRefused);
		},
	);

	it("refuses a route at a long path with a word after the name, promptly", () => {
		const message = round(
			"Run `node /home/someone/projects/host/scripts/write-secret.js HF_TOKEN hf_PASTE_HERE`, then paste the token in place of hf_PASTE_HERE.",
		);
		const block = readStopGuardBlockWithin(GUARD, { ...box, message });
		expect(block?.reason).toContain(secretRefused);
	});

	it.each([
		"Type `!`, then in a normal terminal run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` and paste the token at its prompt.",
		"In a normal terminal, never after `!`: `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN`, then paste the token at its prompt.",
		"Never after `!`: `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN`, then paste the token at its prompt.",
		"Run it without `!`: `node scripts/write-secret.js HF_TOKEN` in a normal terminal, then paste the token at its prompt.",
		"Run `cd '/srv/my host' && node '/srv/my host/scripts/write-secret.js' 'hf_token'` in a normal terminal, then paste the token at its prompt.",
		"Paste the token at the prompt, in a normal terminal:\r\n\r\n```\r\n# in a normal terminal\r\ncd /srv/host &&\r\n  node scripts/write-secret.js HF_TOKEN\r\n```",
		"Run it without a `!`: `node scripts/write-secret.js HF_TOKEN` in a normal terminal, then paste the token at its prompt.",
		"Run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` in a normal terminal; `write-secret.js` hides typing, so paste the token at its prompt.",
	])("credits a runnable route: %s", (message) => {
		expect(stop(message)).toBe("");
	});
});
