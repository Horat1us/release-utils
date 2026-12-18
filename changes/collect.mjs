import { execFileSync } from "node:child_process";
import { parseSubject } from "./subject.mjs";

function git(...args) {
    return execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
}

const resolve = ref => git("rev-parse", "--verify", `${ref}^{commit}`);
const bump = /^(?:Release )?v?\d+\.\d+\.\d+$/;

export function collect({ commit = "HEAD", since, match = [], exclude = [] }) {
    if (git("rev-parse", "--is-shallow-repository") === "true") {
        throw new Error("shallow checkout");
    }
    const toSha = resolve(commit);
    const from = since ?? git("describe", "--tags", "--first-parent", "--abbrev=0",
        ...match.map(pattern => `--match=${pattern}`),
        ...exclude.map(pattern => `--exclude=${pattern}`), `${toSha}^`);
    const fromSha = resolve(from);
    if (since) git("merge-base", "--is-ancestor", fromSha, toSha);

    const log = git("log", "--first-parent", "-z", "--format=%H%x00%s%x00%b", `${fromSha}..${toSha}`);
    const fields = log.split("\0");
    const commits = [];
    let total = 0;
    for (let i = 0; i + 2 < fields.length; i += 3) {
        const subject = fields[i + 1];
        if (bump.test(subject)) continue;
        total++;
        if (commits.length === 200) continue;

        const entry = { sha: fields[i], ...parseSubject(subject) };
        const footer = /^BREAKING[ -]CHANGE:([\s\S]*)/m.exec(fields[i + 2]);
        if (footer) {
            entry.breaking = true;
            const note = footer[1].split(/\n(?:[ \t]*\n|[\w-]+: |[\w-]+ #)/, 1)[0].trim().replace(/\s*\n\s*/g, " ");
            if (note) entry.breakingNote = Array.from(note).slice(0, 300).join("");
        }
        commits.push(entry);
    }

    const changes = { from, fromSha, toSha, total, truncated: total > commits.length, commits };
    while (commits.length && Buffer.byteLength(JSON.stringify(changes)) > 32 * 1024) {
        commits.pop();
        changes.truncated = true;
    }
    return changes;
}
