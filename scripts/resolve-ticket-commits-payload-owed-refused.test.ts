import { describe, expect, it } from "vitest";
import {
	closeAfter,
	core,
	printing,
	saying,
	silenced,
	tidied,
	words,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		describe("a row another ticket left owed (#8297)", () => {
			it("refuses one whose commit moved it to a further outcome (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					silenced,
					{ body: saying("process.exit(3)"), message: "Break it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one whose own reword came before its own outcome move (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{ body: saying('word + "!"'), message: "Reword it (#534)" },
					{ body: saying('""'), message: "Silence it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one that tidied the library after its own outcome move (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{ ...silenced, message: "Silence it (#534)" },
					tidied,
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(`--rebaseline --only ${core}`);
			});

			it("refuses one that then moved the outcome through a file the digest leaves out (pair: passes a close whose commit moved it no further)", () => {
				const r = closeAfter([
					{
						rel: core,
						body: printing("say() + say()"),
						message: "Say it twice (#77)",
					},
					{ body: saying("word.trim()"), message: "Tidy it (#534)" },
					{ rel: words, body: '{ "word": "" }\n', message: "Empty it (#534)" },
				]);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain("outcome-moved");
			});
		});
	});
});
