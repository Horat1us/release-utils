#!/usr/bin/env node
import { parseArgs } from "node:util";
import { markdown } from "./markdown.mjs";
import { collect } from "./collect.mjs";

const { values } = parseArgs({
    options: {
        format: { type: "string", default: "json" },
        commit: { type: "string" },
        since: { type: "string" },
        match: { type: "string", multiple: true },
        exclude: { type: "string", multiple: true },
    },
});

if (!["json", "markdown"].includes(values.format)) {
    console.error("Expected --format=json or --format=markdown");
    process.exit(1);
}

try {
    const changes = collect(values);
    console.log(values.format === "markdown" ? markdown(changes, process.env) : JSON.stringify(changes));
} catch (error) {
    console.warn("release-changes: history unavailable:", error.message);
}
