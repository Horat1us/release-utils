import { groupChanges, summary } from "../notify/changes.mjs";

export function markdown(changes, { GITHUB_SERVER_URL, GITHUB_REPOSITORY }) {
    const sections = groupChanges(changes);
    const intro = summary(changes, sections, ", ");
    if (!changes.total) return intro + ".";

    const lines = [intro];
    for (const { title, items } of sections) {
        lines.push("", `## ${title}`);
        for (const { scope, description, refs, breakingNote } of items) {
            const prefix = scope ? `**${scope}:** ` : "";
            const suffix = refs?.length ? ` (${refs.join(", ")})` : "";
            lines.push(`- ${prefix}${description}${suffix}`);
            if (breakingNote) lines.push(`  > ${breakingNote}`);
        }
    }

    if (GITHUB_SERVER_URL && GITHUB_REPOSITORY) {
        const repo = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`;
        lines.push("", `**All changes:** ${repo}/compare/${changes.fromSha}...${changes.toSha}`);
    }
    return lines.join("\n");
}
