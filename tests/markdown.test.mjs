import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { markdown } from "../changes/markdown.mjs";

const github = { GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "example-org/example-api" };
const link = "**All changes:** https://github.com/example-org/example-api/compare/aaa...bbb";
const range = (...commits) => ({
    from: "v1", fromSha: "aaa", toSha: "bbb", total: commits.length, truncated: false, commits,
});

test("breaking changes keep the scope, references and footer", () => {
    const changes = range({
        type: "feat", scope: "api", breaking: true, description: "drop v1",
        refs: ["ABC-12", "#61"], breakingNote: "Use v2.",
    });
    assert.equal(markdown(changes, github), `1 breaking change since v1

## ⚠️ Breaking changes
- **api:** Drop v1 (ABC-12, #61)
  > Use v2.

${link}`);
});

test("features keep every bullet and PR number in chronological order", () => {
    const changes = range(...Array.from({ length: 6 }, (_, i) => ({ type: "feat", description: "add", refs: ["#" + (6 - i)] })));
    assert.equal(markdown(changes, {}), `6 features since v1

## ✨ Features
- Add (#1)
- Add (#2)
- Add (#3)
- Add (#4)
- Add (#5)
- Add (#6)`);
});

for (const [type, title] of [["fix", "🐛 Fixes"], ["perf", "⚡ Improvements"], ["revert", "Changes"], ["ci", "Internal"]]) {
    test(`${title} without both GitHub variables`, () => {
        const changes = range({ type, description: "update" });
        for (const env of [{ GITHUB_SERVER_URL: github.GITHUB_SERVER_URL }, { GITHUB_REPOSITORY: github.GITHUB_REPOSITORY }]) {
            assert.ok(markdown(changes, env).endsWith(`## ${title}\n- Update`));
        }
    });
}

test("unknown format exits 1 and lists the supported formats", () => {
    const result = spawnSync(process.execPath, ["changes/index.mjs", "--format=md"], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /json.*markdown/);
});

test("empty range", () => {
    assert.equal(markdown(range(), github), "No changes since v1.");
});

test("truncated range ends with the compare link", () => {
    const changes = range(...Array(200).fill({ type: "fix", description: "retry" }));
    const notes = markdown({ ...changes, truncated: true, total: 210 }, github);
    assert.ok(notes.startsWith("210 changes since v1\n"));
    assert.ok(notes.endsWith(link));
});
