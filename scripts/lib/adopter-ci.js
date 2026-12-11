const path = require("node:path");
const { dataOrThrow, readText } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");
const { coreIsCheckout, coreRoot } = require("./script-path.js");
const { CORE_MARKER } = require("./ci-workflow.js");
const { CHECKOUT_STEP, SETUP_NODE_STEP } = require("./lander-job-names.js");

// 2.9 min measured, workflow-core#5347
const DEFAULT_TIMEOUT_MINUTES = 15;

const CHECKOUT = "actions/checkout@11d5960a326750d5838078e36cf38b85af677262";
const SETUP_NODE =
	"actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const SEMGREP = "1.182.1";

// setup-node matches its tool cache by semver range before downloading:
// https://github.com/actions/setup-node/blob/main/docs/advanced-usage.md#check-latest-version
/** @returns {string} */
function readNodeVersionRange() {
	const manifest = coreIsCheckout() ? "package.json" : "engines.json";
	const file = path.join(coreRoot(), manifest);
	const text = dataOrThrow(readText(file));
	if (text === null)
		throw new Error(
			`${file} is absent, so the CI node-version has no engines floor to derive from`,
		);
	const floor = asObject(asObject(JSON.parse(text))?.engines)?.node;
	const version =
		typeof floor === "string"
			? /^>=(\d+\.\d+\.\d+)$/.exec(floor)?.[1]
			: undefined;
	if (!version)
		throw new Error(
			`${file} engines.node is ${floor}, not the >=x.y.z floor the CI node-version is derived from`,
		);
	return `^${version}`;
}

/** @returns {string} */
const renderJobEnv = () => `    env:
      WORKFLOW_CORE_CHECKOUT: \${{ github.workspace }}/.workflow-core
      WFC_PLUGIN_ROOT: \${{ github.workspace }}/.workflow-core
      CLAUDE_PROJECT_DIR: \${{ github.workspace }}
      # Job-level env cannot read the runner context:
      # https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability
      NODE_COMPILE_CACHE: \${{ github.workspace }}/../node-compile-cache
`;

const REPO_SETUP_STEP = "Repo setup";

/**
 * @param {readonly string[]} [setup]
 * @returns {string}
 */
const renderRepoSetup = (setup) =>
	setup?.length
		? `
      - name: ${REPO_SETUP_STEP}
        run: |
${setup.map((c) => `          ${c}\n`).join("")}`
		: "";

/**
 * @param {{ref?: string, setup: readonly string[] | undefined}} tree
 * @returns {string}
 */
function renderSetupSteps({ ref, setup }) {
	return `    steps:
      # Full history: the doc-map checks read git log.
      - name: ${CHECKOUT_STEP}
        uses: ${CHECKOUT} # v4
        with:
${ref ? `          ref: ${ref}\n` : ""}          fetch-depth: 0
          persist-credentials: false

      - name: ${SETUP_NODE_STEP}
        uses: ${SETUP_NODE} # v4
        with:
          node-version: "${readNodeVersionRange()}"

      # Inline, not the plugin's own pin reader (lib/plugin-state.js): the
      # plugin is checked out only once this step has read where it is.
      - id: core-pin
        name: Read the workflow-core pin
        run: |
          node - >> "$GITHUB_OUTPUT" <<'EOF'
          const fs = require("node:fs");
          let settings;
          try {
            settings = JSON.parse(fs.readFileSync(".claude/settings.json", "utf8"));
          } catch (e) {
            if (e.code !== "ENOENT") {
              console.error(\`.claude/settings.json will not read, so no workflow-core pin can be found: \${e.message} — commit a settings.json that parses and pins a workflow-core release tag\`);
              process.exit(1);
            }
          }
          const known = settings?.extraKnownMarketplaces ?? {};
          const key = Object.keys(settings?.enabledPlugins ?? {}).find((k) => {
            const [name, marketplace] = k.split("@");
            return name === "workflow-core" && Object.hasOwn(known, marketplace);
          });
          const source = key ? (known[key.split("@")[1]]?.source ?? {}) : {};
          const ref = source.ref;
          const repo =
            source.repo ??
            /github\\.com[/:]([^/]+\\/[^/]+?)(?:\\.git)?\\/?$/.exec(source.url ?? "")?.[1];
          if (!repo || !/^v?\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(ref ?? "")) {
            console.error(\`.claude/settings.json pins no workflow-core release tag on GitHub (found: \${ref ?? "none"}\${repo ? \` on \${repo}\` : ""}) — pin a release tag in extraKnownMarketplaces.<marketplace>.source.ref, its source a GitHub repo or url\`);
            process.exit(1);
          }
          console.log(\`repo=\${repo}\`);
          console.log(\`ref=v\${ref.replace(/^v/, "")}\`);
          EOF

      - name: ${CHECKOUT_STEP}
        uses: ${CHECKOUT} # v4
        with:
          repository: \${{ steps.core-pin.outputs.repo }}
          ref: \${{ steps.core-pin.outputs.ref }}
          persist-credentials: false
          path: .workflow-core
      # Kept out of every git-reading check's view of the tree.
      - run: echo /.workflow-core/ >> .git/info/exclude

      - name: Install dependencies
        run: |
          if [ -f package-lock.json ]; then npm ci; fi
          if [ -f requirements-dev.txt ]; then python3 -m pip install --require-hashes --only-binary ":all:" -r requirements-dev.txt; fi
${renderRepoSetup(setup)}`;
}

/**
 * @param {import("./workflow-core-config.js").Ci} ci
 * @param {readonly string[]} [setup]
 * @returns {string}
 */
function renderCiWorkflow(
	{ runner, timeoutMinutes = DEFAULT_TIMEOUT_MINUTES },
	setup,
) {
	return `${CORE_MARKER} Written by workflow-core's upgrade from the \`ci\` key in
# .claude/workflow-core.json, and REWRITTEN on every bump. Change the key, not
# this file. What it runs: the plugin's scripts/lib/adopter-ci.js.
name: workflow-core CI

on:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  ci:
    name: Tests and guards
    runs-on: ${runner}
    timeout-minutes: ${timeoutMinutes}
${renderJobEnv()}${renderSetupSteps({ setup })}
      - name: Commands and shipped checks
        run: node .workflow-core/scripts/adopter-ci.js

      # In place of CodeQL. ERROR severity only, so a finding is one to act
      # on; silence a false positive with a \`nosemgrep: <rule-id>\` comment
      # carrying the reason.
      - name: Semgrep
        if: \${{ !cancelled() }}
        run: pipx run semgrep==${SEMGREP} scan --config p/default --severity ERROR --error --metrics off --exclude .workflow-core
`;
}

module.exports = {
	renderCiWorkflow,
	renderJobEnv,
	renderSetupSteps,
};
