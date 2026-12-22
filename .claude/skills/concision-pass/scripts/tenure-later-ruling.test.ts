// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	commit,
	run,
	SENTENCE,
	setUpTenureRepo,
	write,
} from "./tenure-testkit.ts";

setUpTenureRepo();

const TOO_COMMON_WARNING =
	"commit messages repo-wide — too common to trust as a ruling on this specific " +
	"line, so read what follows as candidates rather than rulings";

describe("the later-ruling scan (mantahostels#3134)", () => {
	it("names the enclosing function and the commit ruling its line kept, a change -S cannot see", () => {
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """The lowest rate quoted for a room on this page.\n\n' +
				"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
				'    """\n' +
				"    return None\n",
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """The lowest rate quoted for a room on this page.\n\n' +
				"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
				'    """\n' +
				"    return None\n\n\ndef unrelated():\n    pass\n",
		);
		commit(
			"page.py",
			"Drain six page-check lines\n\n" +
				"booking_dorm_rate: the page inventory, the residual reason already standing",
		);

		const { code, out } = run(
			"ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.",
			"page.py",
		);

		expect(code).toBe(0);
		expect(out).toContain("enclosing identifier: booking_dorm_rate");
		expect(out).toContain("Drain six page-check lines");
	});

	it("matches a plain-English name for a CONSTANT_CASE identifier", () => {
		write(
			"page.py",
			"# The phrases a platform prints above an owner's reply.\nREPLY_MARKERS = (\n" +
				'    r"Owner response"\n)\n',
		);
		commit("page.py", "add the reply marker check");
		write(
			"page.py",
			"# The phrases a platform prints above an owner's reply.\nREPLY_MARKERS = (\n" +
				'    r"Owner response"\n)\n\n\ndef unrelated():\n    pass\n',
		);
		commit(
			"page.py",
			"Cut the page-check comments restating their own rules\n\n" +
				"The reply markers keep the residual they bound.",
		);

		const { code, out } = run(
			"The phrases a platform prints above an owner's reply.",
			"page.py",
		);

		expect(code).toBe(0);
		expect(out).toContain("enclosing identifier: REPLY_MARKERS");
		expect(out).toContain(
			"Cut the page-check comments restating their own rules",
		);
	});

	it("says none, not unresolved, where no enclosing identifier sits nearby", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain(
			"no enclosing function, class or constant name found",
		);
	});

	it("shows the newest matching commits under the display cap, not the oldest", () => {
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """The lowest rate quoted for a room on this page.\n\n' +
				"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
				'    """\n',
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		let body =
			"def booking_dorm_rate(page_text):\n" +
			'    """The lowest rate quoted for a room on this page.\n\n' +
			"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
			'    """\n';
		for (const n of ["one", "two", "three", "four"]) {
			body += `\n\ndef unrelated_${n}():\n    pass\n`;
			write("page.py", body);
			commit(
				"page.py",
				n === "four"
					? "booking_dorm_rate: the actual ruling, newest of all"
					: `booking_dorm_rate: unrelated note ${n}`,
			);
		}

		const { code, out } = run(
			"ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.",
			"page.py",
		);

		expect(code).toBe(0);
		expect(out).toContain("the actual ruling, newest of all");
		expect(out).toContain("(+1 older, not shown)");
		expect(out).not.toContain("unrelated note one");
	});

	it("excludes a commit touching the file whose message never names the identifier", () => {
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """The lowest rate quoted for a room on this page.\n\n' +
				"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
				'    """\n',
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """The lowest rate quoted for a room on this page.\n\n' +
				"    ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.\n" +
				'    """\n\n\ndef unrelated():\n    pass\n',
		);
		commit("page.py", "Fix an unrelated formatting glitch in the collector");

		const { code, out } = run(
			"ANCHORED TO THE PRICE ROWS, NOT TO THE PAGE.",
			"page.py",
		);

		expect(code).toBe(0);
		expect(out).toContain("none mentioning");
		expect(out).not.toContain("Fix an unrelated formatting glitch");
	});

	it("does not match a short identifier inside an unrelated longer word", () => {
		write(
			"page.py",
			'def res(page_text):\n    """A comment on this function."""\n',
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		write(
			"page.py",
			"def res(page_text):\n" +
				'    """A comment on this function."""\n\n\ndef unrelated():\n    pass\n',
		);
		commit(
			"page.py",
			"Cut duplicated test setup and check the reserved-rooms results still pass",
		);

		const { code, out } = run("A comment on this function.", "page.py");

		expect(code).toBe(0);
		expect(out).toContain("none mentioning");
		expect(out).not.toContain("Cut duplicated test setup");
	});

	it("does not read a Markdown 'Word:' line as a declaration", () => {
		write(
			"notes.md",
			"Scope: the census behind this rule.\n\n" +
				"A reward code is single use and expires ninety days after issue.\n",
		);
		commit("notes.md", "add the rule");

		const { code, out } = run(
			"A reward code is single use and expires ninety days after issue.",
			"notes.md",
		);

		expect(code).toBe(0);
		expect(out).not.toContain("enclosing identifier: Scope");
		expect(out).toContain(
			"no enclosing function, class or constant name found",
		);
	});

	it("warns that an identifier's words are too common in commit messages to trust (mantahostels#3155)", () => {
		write(
			"page.py",
			'def hostel(page_text):\n    """A comment on this function."""\n',
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		for (let i = 0; i < 20; i++) {
			write("filler.md", `filler ${i}\n`);
			commit("filler.md", `Mention hostel again, filler commit ${i}`);
		}

		const { code, out } = run("A comment on this function.", "page.py");

		expect(code).toBe(0);
		expect(out).toContain(
			`identifier "hostel" matches 21 ${TOO_COMMON_WARNING}`,
		);
	});

	it("does not warn for an identifier whose words are rare in commit messages (mantahostels#3155)", () => {
		write(
			"page.py",
			"def booking_dorm_rate(page_text):\n" +
				'    """A comment on this function."""\n',
		);
		commit("page.py", "Read each hostel's page and fill its dossier");
		write("notes.md", "note\n");
		commit(
			"notes.md",
			"Add the booking dorm rate helper referenced from page.py",
		);

		const { code, out } = run("A comment on this function.", "page.py");

		expect(code).toBe(0);
		expect(out).toContain('none mentioning "booking_dorm_rate"');
		expect(out).not.toContain(TOO_COMMON_WARNING);
	});

	it("stays silent about frequency where the identifier was never searchable (mantahostels#3155)", () => {
		write("page.py", '_ = 1\n"""A comment on this function."""\n');
		commit("page.py", "Read each hostel's page and fill its dossier");

		const { code, out } = run("A comment on this function.", "page.py");

		expect(code).toBe(3);
		expect(out).toContain("holds no word characters");
		expect(out).not.toContain(TOO_COMMON_WARNING);
	});
});
