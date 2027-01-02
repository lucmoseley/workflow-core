// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { isNetworkFault, remoteBackoffMs } from "./network-fault.js";

describe("remoteBackoffMs (#7386)", () => {
	it.each([
		["a garbled override", "soon", 4000],
		["no override", undefined, 4000],
		["a valid override", "10", 10],
	])(
		"backs off from %s, jittered within half either side",
		(_, value, base) => {
			vi.stubEnv("WFC_REMOTE_BACKOFF_MS", value);
			const ms = remoteBackoffMs(2);
			expect(ms).toBeGreaterThanOrEqual(base * 2 * 0.5);
			expect(ms).toBeLessThan(base * 2 * 1.5);
		},
	);

	it("takes an override of 0", () => {
		vi.stubEnv("WFC_REMOTE_BACKOFF_MS", "0");
		expect(remoteBackoffMs(2)).toBe(0);
	});
});

describe("isNetworkFault on gh's own wording (#8758)", () => {
	const failedGet =
		'Get "https://api.github.com/repos/o/r/actions/workflows/w.yml"';
	it.each([
		`${failedGet}: dial tcp 20.26.156.210:443: connect: no route to host`,
		`${failedGet}: dial tcp 20.205.243.168:443: i/o timeout`,
		`${failedGet}: read tcp 10.0.0.2:5000->20.26.156.210:443: read: connection reset by peer`,
		`${failedGet}: net/http: TLS handshake timeout`,
		"error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com",
	])("reads %s as a network fault", (stderr) => {
		expect(isNetworkFault({ stderr })).toBe(true);
	});

	it("reads a request gh sent and was refused as no network fault", () => {
		const stderr = `${failedGet}: HTTP 403: Resource not accessible`;
		expect(isNetworkFault({ stderr })).toBe(false);
	});
});
