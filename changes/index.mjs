#!/usr/bin/env node
import { parseArgs } from "node:util";
import { collect } from "./collect.mjs";

const { values } = parseArgs({
    options: {
        commit: { type: "string" },
        since: { type: "string" },
        match: { type: "string", multiple: true },
        exclude: { type: "string", multiple: true },
    },
});

try {
    console.log(JSON.stringify(collect(values)));
} catch (error) {
    console.warn("release-changes: history unavailable:", error.message);
}
