// Shared by config and format to avoid a circular import.
// One hashtag per name: other characters (`-`, `/`, `.`, spaces) become `_`; null when empty or all digits.
export const toHashtag = (value) => {
    const tag = String(value || "").normalize("NFC").replace(/^#+/, "").toLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    return tag && !/^\d+$/.test(tag) ? `#${tag}` : null;
};
