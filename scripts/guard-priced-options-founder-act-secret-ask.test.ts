// @vitest-environment node

import { describe, expect, it } from "vitest";
import { REFUSED, round, stop } from "./lib/founder-act-testkit.ts";

describe("a secret ask (#1031)", () => {
	const secretRefused = "supply a credential in a question option";

	it.each([
		"Paste your Hugging Face token into `~/.hf.env`, then reply done.",
		"You paste the token here and I write it to `.env`.",
		"Enter the API key in this chat.",
		"Give me the deploy token and I set it up.",
		"Paste your OpenAI key into `.env`.",
		"Paste the token here; write-secret is broken.",
		"Share the token with this session.",
	])("is refused, printing the SECRET paragraph's line: %s", (a) => {
		const text = stop(round(a));
		expect(text).toContain(secretRefused);
		expect(text).toMatch(/Q1 \(A\): “/);
		expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
	});

	it.each([
		"Run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` in a normal terminal; it prints the name, never the value.",
		"I rotate the deploy token.",
		"I'll paste the token into the vendor form myself.",
		"Pick the type of token the vendor issues.",
		"Run the trial, which spends about 10k output tokens.",
		"Adopt Tailwind, so components paste in and the rewrite shrinks to token re-mapping.",
		"Give the token Secrets write access, then re-run the sync.",
		"Send the hand-over, then the rest ranked by how many tokens each costs.",
	])("passes: %s", (a) => {
		expect(stop(round(a))).toBe("");
	});

	it("passes an option pointing at a sibling that carries the route", () => {
		const text = round(
			"Run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` in a normal terminal.",
		).replace(
			"(B) Leave it for now.",
			"(B) Create a new key first, then paste the (A) line with that key.",
		);
		expect(stop(text)).toBe("");
	});

	it("leaves the Confidence line unread", () => {
		const text = round("Run the trial.").replace(
			"It is cheap.",
			"You provide the token budget, so it is cheap.",
		);
		expect(stop(text)).toBe("");
	});

	it("prints the hand-over once beside a placeholder refusal", () => {
		const text = stop(round("Paste `! <cmd>`, then paste your API key here."));
		expect(text).toContain(REFUSED);
		expect(text).toContain(secretRefused);
		expect(text.match(/A SECRET he must supply/g)).toHaveLength(1);
	});

	it("spends the founder-act counter, not a new one", () => {
		const secret = round("Paste your API key here.");
		const placeholder = round("Paste `! <cmd>` and reply done.");
		expect(stop(secret)).toContain(secretRefused);
		expect(stop(placeholder)).toContain(REFUSED);
		expect(stop(secret)).toContain(secretRefused);
		expect(stop(secret)).toBe("");
	});
});

describe("a secret ask in prose (#1817)", () => {
	const proseRefused = "This turn's prose has the founder supply a credential";

	it.each([
		"Open your own terminal, run `nano ~/.hf.env`, type `export HF_TOKEN=` and paste the token straight after it. Then tell me done.",
		"Install Podman first: you run it or supply the password.",
		"Don't paste the key here. Put it in `~/.bfl.env`, then tell me “key added”.",
	])("is refused, printing the SECRET paragraph's line: %s", (message) => {
		const text = stop(message);
		expect(text).toContain(proseRefused);
		expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
		expect(text).toContain("RE-SEND THE CORRECTED MESSAGE.");
		expect(text).not.toContain("RE-SEND ONLY THE CORRECTED QUESTION");
	});

	it("is refused on a background job's lone hand-over (#926)", () => {
		const text = stop(
			"Create the token, then paste the token into `.env`:\n\n" +
				"```\nnano .env\n```\n\nReply done once it is saved.\n\n" +
				"needs input: the token in `.env`",
			{ job: true },
		);
		expect(text).toContain(proseRefused);
	});

	it("is refused where a broken route sits in a fence indented past 64 columns (#5534)", () => {
		const indent = " ".repeat(65);
		const text = stop(
			"```\ncd /x && node scripts/write-secret.js FOO_KEY\n```\nthen\n" +
				`${indent}\`\`\`\nnode scripts/write-secret.js FOO_KEY && echo $FOO_KEY\n${indent}\`\`\`\n` +
				"paste your token",
		);
		expect(text).toContain(proseRefused);
	});

	it.each([
		"Run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` in a normal terminal, then paste the token at its hidden prompt.",
		"I can't supply the password, so the kernel half waits.",
		"A model cannot supply the key, so you mark it.",
		"Still waiting on what share of spend thinking tokens carry.",
		"#1530: the config type warnings for seven keys are never printed.",
		"If the classifier refuses my `tmux send-keys` into your sessions, the run is yours.",
		"Run `! rm ~/core-key` and send back the `gh secret set` output.",
		"The prompt for the other session:\n\n```\nPaste the token into .env\n```",
		"> paste your API key here\n\nThat was the old hand-over.",
		"    > paste your API key here\n\nThat was the old hand-over.",
		"The prompt for the other session:\n\n~~~\nPaste the token into .env\n~~~",
	])("passes: %s", (message) => {
		expect(stop(message)).toBe("");
	});

	it("names a prose ask beside an option's, the hand-over printed once", () => {
		const text = stop(
			`Paste your API key into \`.env\` first.\n\n${round("Paste your API key here.")}`,
		);
		expect(text).toContain(proseRefused);
		expect(text).toContain("supply a credential in a question option");
		expect(text.match(/A SECRET he must supply/g)).toHaveLength(1);
		expect(text).toContain("RE-SEND THE CORRECTED MESSAGE.");
		expect(text).not.toContain("RE-SEND ONLY THE CORRECTED QUESTION");
	});

	it("passes prose whose round option carries the route", () => {
		expect(
			stop(
				`Create the key, then paste the key at the prompt.\n\n${round(
					"Run `cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN` in a normal terminal.",
				)}`,
			),
		).toBe("");
	});
});
