import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
	buildLiveHolder,
	DEAD,
	freshSandbox,
	gitRepo,
	putLock,
	registerSession,
} from "./arbiter-testkit";

const { readClaimedElsewhere } = createRequire(import.meta.url)(
	"./neighbour-dirt.js",
);

const sb = freshSandbox(gitRepo);

describe("readClaimedElsewhere", () => {
	it("names a path a live neighbour claims", () => {
		putLock("docs/b.md", { sessionId: "neighbour", ...buildLiveHolder() });
		expect([...readClaimedElsewhere("me")]).toEqual(["docs/b.md"]);
	});

	it("passes over a claim whose holder ended", () => {
		putLock("docs/b.md", { sessionId: "neighbour", ...DEAD });
		expect([...readClaimedElsewhere("me")]).toEqual([]);
	});

	it("names a path whose holder's pid is dead but whose session the registry shows resumed (#4902)", () => {
		registerSession(sb, "neighbour", process.pid);
		putLock("docs/b.md", { sessionId: "neighbour", ...DEAD });
		expect([...readClaimedElsewhere("me")]).toEqual(["docs/b.md"]);
	});

	it("passes over this session's own claim", () => {
		putLock("docs/b.md", { sessionId: "me", ...buildLiveHolder() });
		expect([...readClaimedElsewhere("me")]).toEqual([]);
	});
});
