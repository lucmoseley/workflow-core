const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
	coreRoot,
	coreIsCheckout,
	withCoreListing,
	CORE_DIRS,
} = require("./script-path.js");
const { readTreeListing } = require("./tree-listing.mts");
const { isCoreRoot } = require("./core-hooks.js");
const {
	CORE_RULES,
	RULES_DIR,
	withHostRootSpelling,
	withRuleStore,
} = require("./rule-text.js");
const { guardCodeDir } = require("./guard-code.js");

/* guess, workflow-core#6077 */
const INSTALL_ROOT_CHARS = path.join(
	guardCodeDir({ HOME: `/home/${"u".repeat(32)}` }),
	"0".repeat(40),
).length;

/* workflow-core#5475: guess. */
const HOST_ROOT_STANDIN = `/${"h".repeat(INSTALL_ROOT_CHARS - 1)}`;

/**
 * @param {string} root
 * @returns {{ dir: string, fallback: string }}
 */
function installStore(root) {
	const dir = path.join(root, RULES_DIR);
	return { dir, fallback: isCoreRoot(root) ? dir : CORE_RULES };
}

/**
 * @param {string | null} core
 * @returns {{ root: string, remove: () => void }}
 */
function makeInstallProbe(core) {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-install-"));
	const root = path.join(
		base,
		"p".repeat(Math.max(1, INSTALL_ROOT_CHARS - base.length - 1)),
	);
	fs.mkdirSync(root);
	if (core)
		for (const dir of CORE_DIRS)
			fs.symlinkSync(path.join(core, dir), path.join(root, dir));
	return {
		root,
		remove: () => fs.rmSync(base, { recursive: true, force: true }),
	};
}

/**
 * @template T
 * @param {string} root
 * @param {() => T} read
 * @returns {T}
 */
function asInstall(root, read) {
	if (!coreIsCheckout()) return read();
	const store = installStore(root);
	const listing = isCoreRoot(root) ? readTreeListing(root) : null;
	const probe = makeInstallProbe(listing ? null : coreRoot());
	const before = process.env.WFC_SCRIPT_ROOT;
	process.env.WFC_SCRIPT_ROOT = probe.root;
	try {
		return withCoreListing(listing, () =>
			withRuleStore(store.dir, store.fallback, () =>
				withHostRootSpelling(HOST_ROOT_STANDIN, read),
			),
		);
	} finally {
		if (before === undefined) delete process.env.WFC_SCRIPT_ROOT;
		else process.env.WFC_SCRIPT_ROOT = before;
		probe.remove();
	}
}

module.exports = { asInstall, installStore };
