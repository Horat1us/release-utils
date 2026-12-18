import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { parseSubject } from "@horat1us/release-utils/changes";

test("type, optional scope and breaking marker", () => {
    for (const type of "feat fix perf refactor revert docs test build ci chore style".split(" ")) {
        assert.deepEqual(parseSubject(`${type}: x`), { type, description: "x" });
    }
    assert.deepEqual(parseSubject("fix!: x"), { type: "fix", breaking: true, description: "x" });
    assert.deepEqual(parseSubject("feat(api/v2.0-new)!: drop v1 (#61)"), {
        type: "feat", scope: "api/v2.0-new", breaking: true, description: "drop v1", refs: ["#61"],
    });
});

test("ticket and pull request refs in order", () => {
    assert.deepEqual(parseSubject("[ABC-12] fix(api): list items (ABC-13) (#61)"), {
        type: "fix", scope: "api", description: "list items", refs: ["ABC-12", "ABC-13", "#61"],
    });
    assert.deepEqual(parseSubject("[ABC-12] Sitemap updated"), {
        description: "Sitemap updated", refs: ["ABC-12"],
    });
});

test("GitHub revert", () => {
    assert.deepEqual(parseSubject('Revert "feat: x"'), { type: "revert", description: "feat: x" });
});

test("subjects outside the format have no type", () => {
    for (const description of ["", "Feat: x", "other: x", "fix(API): x", "fix(): x", "fix:x", "fix: "]) {
        assert.deepEqual(parseSubject(description), { description });
    }
});

function check(PR_TITLE, ...args) {
    return spawnSync(process.execPath, ["changes/check-title.mjs", ...args], {
        env: { PR_TITLE }, encoding: "utf8",
    });
}

test("commit-format reads PR_TITLE and reports the expected format", () => {
    assert.equal(check("feat: x").status, 0);
    const result = check("update sitemap");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /<description>.*feat/);
});

test("--types narrows the allowed types", () => {
    assert.equal(check("fix: x", "--types=feat,fix").status, 0);
    assert.equal(check("docs: x", "--types=feat,fix").status, 1);
});
