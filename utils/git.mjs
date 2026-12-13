import { execFileSync } from "child_process";
import * as version from "./version.mjs";

export function read() {
    const lastRev = execFileSync("git", ["rev-list", "--tags", "--max-count=1"], { stdio: "pipe" })
        .toString()
        .trim();
    if (!lastRev) {
        return false;
    }
    const lastTag = execFileSync("git", ["describe", "--tags", lastRev], { stdio: "pipe" })
        .toString()
        .trim();
    return version.regExp.test(lastTag) && lastTag || false;
}

export function commit(version, message) {
    if (!message) {
        message = `Release ${version}`;
    } else {
        message = `[${version}] ${message}`;
    }
    execFileSync("git", ["commit", "-am", message], { stdio: "inherit" });
}

export function tag(version) {
    execFileSync("git", ["tag", version]);
    console.log(`git tag ${version}`);
}
