// @vitest-environment node

import cp, { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readEnvFileValue } from "./lib/env-file.js";
import {
	config,
	makeStoreDir,
	read,
	refused,
	run,
	SECRET,
	store,
	storeIn,
	writeSecretFixture,
} from "./write-secret-testkit.ts";

writeSecretFixture();

describe("write-secret", () => {
	const whyAbove = (dir: string, why: string) =>
		`${dir}, above its directory, ${why}, so another user could swap the directory for one of theirs. Point XDG_CONFIG_HOME at a directory on a local filesystem whose every parent is yours or root's and writable by no one else, then re-run.`;

	it("refuses with exit 1, writing nothing, where a directory above the file's is writable by others (#3663)", () => {
		const shared = path.join(config, "shared");
		fs.mkdirSync(shared);
		fs.chmodSync(shared, 0o777);
		const xdg = path.join(shared, "cfg");
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: xdg });
		expect(r.status).toBe(1);
		expect(r.stderr).toBe(
			refused(
				whyAbove(shared, "is writable by others and not sticky"),
				storeIn(xdg),
			),
		);
		expect(fs.readdirSync(shared)).toEqual([]);
	});

	it("refuses with exit 1 where the config directory is a symlink into a directory others can write (#3663)", () => {
		const shared = path.join(config, "shared");
		fs.mkdirSync(path.join(shared, "cfg"), { recursive: true });
		fs.chmodSync(shared, 0o777);
		const link = path.join(config, "linked");
		fs.symlinkSync(path.join(shared, "cfg"), link);
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: link });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			whyAbove(shared, "is writable by others and not sticky"),
		);
		expect(fs.readdirSync(path.join(shared, "cfg"))).toEqual([]);
	});

	it("refuses with exit 1 where a symlink the config path passes through mid-way lies in a directory others can write (#3715)", () => {
		const shared = path.join(config, "shared");
		const data = path.join(config, "data", "cfg");
		const home = path.join(config, "home");
		fs.mkdirSync(shared);
		fs.chmodSync(shared, 0o777);
		fs.mkdirSync(data, { recursive: true, mode: 0o700 });
		fs.mkdirSync(home);
		fs.symlinkSync(data, path.join(shared, "link2"));
		fs.symlinkSync(path.join(shared, "link2"), path.join(home, ".config"));
		const r = run(["K"], SECRET, {
			XDG_CONFIG_HOME: path.join(home, ".config"),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			whyAbove(shared, "is writable by others and not sticky"),
		);
		expect(fs.readdirSync(data)).toEqual([]);
	});

	it("refuses with exit 1 where a directory above the file's cannot be checked (#3663)", () => {
		const locked = path.join(config, "locked");
		fs.mkdirSync(path.join(locked, "cfg"), { recursive: true });
		fs.chmodSync(locked, 0o000);
		try {
			const xdg = path.join(locked, "cfg");
			const r = run(["K"], SECRET, { XDG_CONFIG_HOME: xdg });
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				whyAbove(xdg, "could not be checked (EACCES)"),
			);
		} finally {
			fs.chmodSync(locked, 0o700);
		}
	});

	it("writes under a sticky directory others can write, as /tmp is (#3663)", () => {
		const sticky = path.join(config, "sticky");
		fs.mkdirSync(sticky);
		fs.chmodSync(sticky, 0o1777);
		const xdg = path.join(sticky, "cfg");
		expect(run(["K"], SECRET, { XDG_CONFIG_HOME: xdg }).status).toBe(0);
		expect(readEnvFileValue(storeIn(xdg), "K")).toBe(SECRET);
	});

	const me = os.userInfo();
	interface UserDb {
		group?: string;
		nsswitch?: string;
		userdb?: Record<string, string[]>;
	}
	const fakeUserDb = ({
		group = `${me.username}:x:${me.gid}:\n`,
		nsswitch = "passwd: files\ngroup: files\n",
		userdb = {},
	}: UserDb = {}) => {
		const files = new Map<unknown, string>([
			["/etc/group", group],
			[
				"/etc/passwd",
				`${me.username}:x:${me.uid}:${me.gid}::/home/me:/bin/sh\n`,
			],
			["/etc/nsswitch.conf", nsswitch],
		]);
		const realRead = fs.readFileSync;
		vi.spyOn(fs, "readFileSync").mockImplementation(
			((p: fs.PathOrFileDescriptor, ...rest: [never]) =>
				files.get(p) ?? realRead(p, ...rest)) as typeof fs.readFileSync,
		);
		const realDir = fs.readdirSync;
		vi.spyOn(fs, "readdirSync").mockImplementation(((
			p: fs.PathLike,
			...rest: [never]
		) => {
			if (typeof p !== "string" || !p.includes("userdb"))
				return realDir(p, ...rest);
			const entries = userdb[p];
			if (entries === undefined)
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return entries;
		}) as typeof fs.readdirSync);
	};
	const groupShared = () => {
		const shared = path.join(config, "shared");
		fs.mkdirSync(shared);
		fs.chmodSync(shared, 0o775);
		return shared;
	};

	it.each<[string, UserDb]>([
		["with lookups reading only the files", {}],
		[
			"with systemd serving only dynamic users",
			{
				nsswitch: "passwd: files systemd\ngroup: files systemd\n",
				userdb: { "/run/systemd/userdb": ["io.systemd.DynamicUser"] },
			},
		],
	])(
		"writes under a directory writable only by the user's private group, as `pam_umask usergroups` leaves ~/.config, %s (#3676)",
		(_label, db) => {
			fakeUserDb(db);
			const xdg = path.join(groupShared(), "cfg");
			expect(run(["K"], SECRET, { XDG_CONFIG_HOME: xdg }).status).toBe(0);
			expect(readEnvFileValue(storeIn(xdg), "K")).toBe(SECRET);
		},
	);

	it("refuses with exit 1, writing nothing, where the group that can write a directory above the file's lists another member (#3676)", () => {
		fakeUserDb({ group: `${me.username}:x:${me.gid}:${me.username},other\n` });
		const shared = groupShared();
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: path.join(shared, "cfg") });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			whyAbove(shared, "is writable by others and not sticky"),
		);
		expect(fs.readdirSync(shared)).toEqual([]);
	});

	const grantByAcl = (dir: string, uid: number) => {
		execFileSync("python3", [
			"-c",
			[
				"import os, struct, sys",
				"U = 0xFFFFFFFF",
				"rows = [(1, 7, U), (2, 7, int(sys.argv[2])), (4, 7, U), (16, 7, U), (32, 5, U)]",
				"acl = struct.pack('<I', 2) + b''.join(struct.pack('<HHI', *r) for r in rows)",
				"os.setxattr(sys.argv[1], 'system.posix_acl_access', acl)",
			].join("\n"),
			dir,
			String(uid),
		]);
	};

	const fakeLsFirst = () => {
		const bin = path.join(config, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(
			path.join(bin, "ls"),
			`#!/bin/sh\ncase "$1" in --version) echo 'ls (GNU coreutils) 9.4';; *) echo 'drwxrwxr-x 2 u u 4096 Jan 1 00:00 x';; esac\n`,
			{ mode: 0o755 },
		);
		return { PATH: `${bin}:${process.env.PATH ?? ""}` };
	};

	it.each<[string, () => Record<string, string>]>([
		["", () => ({})],
		[", an `ls` first on PATH hiding it", fakeLsFirst],
	])(
		"refuses with exit 1, writing nothing, where an ACL lets another user write a directory above the file's, whatever its owning group%s (#3715)",
		(_l, env) => {
			fakeUserDb();
			const shared = groupShared();
			grantByAcl(shared, me.uid + 1);
			const xdg = path.join(shared, "cfg");
			const r = run(["K"], SECRET, { XDG_CONFIG_HOME: xdg, ...env() });
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				whyAbove(shared, "is writable by others and not sticky"),
			);
			expect(fs.readdirSync(shared)).toEqual([]);
		},
	);

	const fakeMount = (under: string, type: number | null) => {
		const real = fs.statfsSync;
		vi.spyOn(fs, "statfsSync").mockImplementation(((
			p: fs.PathLike,
			...rest: [never]
		) => {
			const st = real(p, ...rest);
			const rel = path.relative(under, String(p));
			if (rel.startsWith("..") || path.isAbsolute(rel)) return st;
			if (type === null)
				throw Object.assign(new Error("EACCES"), { code: "EACCES" });
			return { ...st, type };
		}) as typeof fs.statfsSync);
	};
	const onMount = (kind: string) =>
		`lies on a ${kind} mount, whose server decides access whatever its mode shows`;

	it.each<[string, number]>([
		["CIFS", 0xff_53_4d_42],
		["CIFS", 0xff_53_4d_42 | 0],
		["SMB2", 0xfe_53_4d_42],
		["9p (WSL's drvfs)", 0x01_02_19_97],
		["FUSE", 0x65_73_55_46],
		["wslfs (WSL 1's drvfs)", 0x53_46_48_46],
		["AFS", 0x53_46_41_4f],
		["AFS", 0x6b_41_46_53],
		["Coda", 0x73_75_72_45],
		["GPFS", 0x47_50_46_53],
	])(
		"refuses with exit 1, writing nothing, where the file's directory lies on a %s mount, whatever its mode (#3726)",
		(kind, type) => {
			const dir = makeStoreDir();
			fakeMount(dir, type);
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toBe(
				refused(
					`its directory ${dir} ${onMount(kind)}, so another user could read or swap the file. Point XDG_CONFIG_HOME at a directory on a local filesystem, then re-run.`,
				),
			);
			expect(fs.existsSync(store())).toBe(false);
		},
	);

	it("refuses with exit 1, writing nothing, where a sticky directory above the file's lies on a 9p mount (#3726)", () => {
		const shared = path.join(config, "shared");
		fs.mkdirSync(shared, { mode: 0o1755 });
		fs.chmodSync(shared, 0o1755);
		fakeMount(shared, 0x01_02_19_97);
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: path.join(shared, "cfg") });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(whyAbove(shared, onMount("9p (WSL's drvfs)")));
		expect(fs.readdirSync(shared)).toEqual([]);
	});

	it("refuses with exit 1, writing nothing, where a directory's filesystem cannot be read (#3726)", () => {
		const dir = makeStoreDir();
		fakeMount(dir, null);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`its directory ${dir} could not have its filesystem read (EACCES)`,
		);
		expect(fs.existsSync(store())).toBe(false);
	});

	it.each<[string, number]>([
		["ext4", 0xef_53],
		["xfs", 0x58_46_53_42],
		["btrfs", 0x91_23_68_3e],
		["tmpfs", 0x01_02_19_94],
		["overlayfs", 0x79_4c_76_30],
	])("writes where every directory lies on %s (#3726)", (_kind, type) => {
		fakeMount("/", type);
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	const FixedLs = ["/usr/bin/ls", "/bin/ls"];

	// #3715, #7787
	const fakeLs = (
		answer: (args: string[]) => Partial<cp.SpawnSyncReturns<string>> | null,
	) => {
		const real = cp.spawnSync;
		vi.spyOn(cp, "spawnSync").mockImplementation(((
			file: string,
			args: string[],
			...rest: [never]
		) => {
			const outcome = FixedLs.includes(file) ? answer(args) : null;
			return outcome === null
				? real(file, args, ...rest)
				: {
						pid: 0,
						output: [null, outcome.stdout ?? "", outcome.stderr ?? ""],
						stdout: "",
						stderr: "",
						status: 0,
						signal: null,
						...outcome,
					};
		}) as typeof cp.spawnSync);
	};
	const lsVersion = (
		version: string,
		outcome: Partial<cp.SpawnSyncReturns<string>> = {},
	) =>
		fakeLs((args) =>
			args[0] === "--version" ? { stdout: `${version}\n`, ...outcome } : null,
		);

	const NfsAcl =
		"carries an ACL on NFS, where an NFSv4 entry can grant another user access no mode bit shows";
	const fakeNfs = () => fakeMount(config, 0x69_69);
	const NfsLs = "ls (GNU coreutils) 9.2";
	const fakeNfsLs = (version = NfsLs) => {
		lsVersion(version);
		fakeNfs();
	};
	const maskedAclDir = (dir: string) => {
		fs.mkdirSync(dir, { recursive: true });
		grantByAcl(dir, me.uid + 1);
		fs.chmodSync(dir, 0o755);
		return dir;
	};

	it("refuses with exit 1, writing nothing, where a directory above the file's carries an ACL on NFS, whatever its mode (#3724)", () => {
		fakeNfsLs();
		const shared = maskedAclDir(path.join(config, "shared"));
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: path.join(shared, "cfg") });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(whyAbove(shared, NfsAcl));
		expect(fs.readdirSync(shared)).toEqual([]);
	});

	it("refuses with exit 1, writing nothing, where the file's directory carries an ACL on NFS (#3724)", () => {
		fakeNfsLs();
		const dir = makeStoreDir();
		grantByAcl(dir, me.uid + 1);
		fs.chmodSync(dir, 0o700);
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`its directory ${dir} ${NfsAcl}, so another user could read or swap the file. Point XDG_CONFIG_HOME at a directory on a local filesystem, then re-run.`,
		);
		expect(r.stderr).not.toContain("chmod");
		expect(fs.existsSync(store())).toBe(false);
	});

	it("refuses with exit 1, writing nothing, where a sticky directory above the file's carries an ACL on NFS (#3724)", () => {
		fakeNfsLs();
		const shared = maskedAclDir(path.join(config, "shared"));
		fs.chmodSync(shared, 0o1755);
		const r = run(["K"], SECRET, { XDG_CONFIG_HOME: path.join(shared, "cfg") });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(whyAbove(shared, NfsAcl));
		expect(fs.readdirSync(shared)).toEqual([]);
	});

	it("writes through a symlinked config directory on NFS whose target carries no ACL (#3724)", () => {
		fakeNfsLs();
		const real = path.join(config, "real");
		fs.mkdirSync(real, { mode: 0o700 });
		const xdg = path.join(config, "xdg");
		fs.mkdirSync(xdg, { mode: 0o700 });
		fs.symlinkSync(real, path.join(xdg, "workflow-core"));
		expect(run(["K"], SECRET, { XDG_CONFIG_HOME: xdg }).status).toBe(0);
		expect(readEnvFileValue(path.join(real, "secrets.env"), "K")).toBe(SECRET);
	});

	it("writes under a directory whose ACL's mask keeps another user from writing, off NFS (#3724)", () => {
		const xdg = path.join(maskedAclDir(path.join(config, "shared")), "cfg");
		expect(run(["K"], SECRET, { XDG_CONFIG_HOME: xdg }).status).toBe(0);
		expect(readEnvFileValue(storeIn(xdg), "K")).toBe(SECRET);
	});

	const noTrustedLs = () => {
		const real = fs.statSync;
		vi.spyOn(fs, "statSync").mockImplementation(((
			p: fs.PathLike,
			...rest: [never]
		) => {
			if (FixedLs.includes(String(p)))
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return real(p, ...rest);
		}) as typeof fs.statSync);
	};

	it("writes on NFS where no directory carries an ACL or lets others write (#3724)", () => {
		fakeNfsLs();
		expect(run(["K"], SECRET).status).toBe(0);
		expect(read()).toBe(`K=${SECRET}\n`);
	});

	it.each(["ls (GNU coreutils) 9.2", "ls (GNU coreutils) 10.0"])(
		"refuses with exit 1, writing nothing, where the file's directory carries an ACL on NFS, under %s (#7787)",
		(version) => {
			fakeNfsLs(version);
			const dir = makeStoreDir();
			grantByAcl(dir, me.uid + 1);
			fs.chmodSync(dir, 0o700);
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(`its directory ${dir} ${NfsAcl}`);
			expect(fs.existsSync(store())).toBe(false);
		},
	);

	it.each([
		"ls (GNU coreutils) 9.1",
		"ls (uutils coreutils) 0.2.2",
		"ls (uutils coreutils) 1.0.0",
	])(
		"writes under a directory writable only by the user's private group, under %s (#3737)",
		(version) => {
			lsVersion(version);
			fakeUserDb({});
			const xdg = path.join(groupShared(), "cfg");
			expect(run(["K"], SECRET, { XDG_CONFIG_HOME: xdg }).status).toBe(0);
			expect(readEnvFileValue(storeIn(xdg), "K")).toBe(SECRET);
		},
	);

	it.each(["ls (uutils coreutils) 0.0.23", "ls (BusyBox) 1.36"])(
		"refuses with exit 1, writing nothing, under a directory writable only by the user's private group, under %s, which marks no ACL (#3737)",
		(version) => {
			lsVersion(version);
			fakeUserDb({});
			const shared = groupShared();
			const r = run(["K"], SECRET, {
				XDG_CONFIG_HOME: path.join(shared, "cfg"),
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				whyAbove(shared, "is writable by others and not sticky"),
			);
			expect(fs.readdirSync(shared)).toEqual([]);
		},
	);

	const NfsUnread =
		"lies on NFS, where an NFSv4 ACL can grant another user access no mode bit shows, and no trusted `ls` answered to show whether it carries one";

	it.each<[string, () => void]>([
		["no trusted `ls` exists", noTrustedLs],
		["`ls --version` exits non-zero", () => lsVersion("", { status: 1 })],
		[
			"`ls --version` times out",
			() =>
				lsVersion("", {
					status: null,
					signal: "SIGTERM",
					error: Object.assign(new Error("spawnSync ls ETIMEDOUT"), {
						code: "ETIMEDOUT",
					}),
				}),
		],
	])(
		"refuses with exit 1, writing nothing, on NFS where %s (#7645)",
		(_l, breakLs) => {
			breakLs();
			fakeNfs();
			makeStoreDir();
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(whyAbove(config, NfsUnread));
			expect(fs.existsSync(store())).toBe(false);
		},
	);

	const NfsBlind =
		"lies on NFS, where an NFSv4 ACL can grant another user access no mode bit shows, and the trusted `ls` cannot show one";

	it.each([
		["a GNU `ls` older than 9.2", "ls (GNU coreutils) 9.1"],
		["a uutils `ls`, which can miss one", "ls (uutils coreutils) 0.13.0"],
		["a uutils `ls` that marks no ACL", "ls (uutils coreutils) 0.0.23"],
		["toybox's `ls`", "toybox 0.8.11"],
		["an unrecognised banner", "ls (Acme coreutils) 9.9"],
	])(
		"refuses with exit 1, writing nothing, on NFS under %s, where GNU 9.2 writes on NFS where no directory carries an ACL (#7787)",
		(_l, version) => {
			fakeNfsLs(version);
			makeStoreDir();
			const r = run(["K"], SECRET);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(whyAbove(config, NfsBlind));
			expect(fs.existsSync(store())).toBe(false);
		},
	);

	const NfsAclUnread =
		"lies on NFS, where an NFSv4 ACL can grant another user access no mode bit shows, and the trusted `ls` could not read whether it carries one";

	it("refuses with exit 1, writing nothing, on NFS where `ls -ld` reports an error yet exits 0, where a clean `ls -ld` writes on NFS where no directory carries an ACL (#7787)", () => {
		fakeLs((args) =>
			args[0] === "--version"
				? { stdout: `${NfsLs}\n` }
				: {
						stdout: "drwx------ 2 u u 4096 Jan 1 00:00 x\n",
						stderr: "ls: x: Permission denied\n",
					},
		);
		fakeNfs();
		makeStoreDir();
		const r = run(["K"], SECRET);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(whyAbove(config, NfsAclUnread));
		expect(fs.existsSync(store())).toBe(false);
	});
});
