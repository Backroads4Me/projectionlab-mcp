// Guards the "ProjectionLab help articles" index in the knowledge resource:
// every page it points at is a live help URL on projectionlab.com, no page is
// listed twice, every entry carries its link, and every group heading names
// plan sections that the data model actually has.

import { test } from "node:test";
import assert from "node:assert/strict";

const { KNOWLEDGE } = await import("../dist/resources/knowledge.js");
const { getDataModelGroups } = await import("../dist/dataModel.js");

const SECTION_HEADING = "## ProjectionLab help articles";
const UNGROUPED_HEADING = "no field the data model records";
const HELP_URL = /^https:\/\/projectionlab\.com\/help\/[a-z0-9-]+$/;

function helpSection() {
  const start = KNOWLEDGE.indexOf(SECTION_HEADING);
  assert.notEqual(start, -1, `the knowledge resource has no "${SECTION_HEADING}" section`);
  return KNOWLEDGE.slice(start);
}

function urlsIn(text) {
  return (text.match(/https?:\/\/[^\s)>\]]+/g) ?? []).map((url) =>
    url.replace(/[.,;:]$/, ""),
  );
}

/** The "- **Title** ..." line of every entry, with its following lines. */
function entries(section) {
  const found = [];
  let group = null;
  for (const line of section.split("\n")) {
    if (line.startsWith("### ")) {
      group = line.slice(4).trim();
    } else if (line.startsWith("- **")) {
      found.push({ group, title: line, lines: [] });
    } else if (found.length > 0) {
      found[found.length - 1].lines.push(line);
    }
  }
  return found;
}

function scopeNames() {
  return new Set(getDataModelGroups().map((group) => group.scope));
}

test("every help URL in the resource is an https://projectionlab.com/help/ URL", () => {
  const malformed = urlsIn(KNOWLEDGE)
    .filter((url) => /projectionlab\.com\/help/.test(url))
    .filter((url) => !HELP_URL.test(url));
  assert.deepEqual(malformed, [], "help links are plain help article pages");
});

test("the index lists only help pages", () => {
  const offSite = urlsIn(helpSection()).filter((url) => !HELP_URL.test(url));
  assert.deepEqual(offSite, [], "the help index links nothing outside the help site");
});

test("the resource links no http:// URL", () => {
  const insecure = urlsIn(KNOWLEDGE).filter((url) => !url.startsWith("https://"));
  assert.deepEqual(insecure, [], "every link is https");
});

test("no URL is listed twice in the resource", () => {
  const seen = new Map();
  const duplicates = [];
  for (const url of urlsIn(KNOWLEDGE)) {
    seen.set(url, (seen.get(url) ?? 0) + 1);
    if (seen.get(url) === 2) duplicates.push(url);
  }
  assert.deepEqual(duplicates, [], "each page is indexed once");
});

test("every index entry links exactly one help page", () => {
  const wrong = [];
  for (const entry of entries(helpSection())) {
    const links = urlsIn([entry.title, ...entry.lines].join("\n"));
    if (links.length !== 1) {
      wrong.push(`${entry.title.trim()} -> ${links.length} URLs`);
    }
  }
  assert.deepEqual(wrong, [], "each entry names its page once");
});

test("every grouped entry names the section fields its page writes to", () => {
  const untagged = entries(helpSection())
    .filter((entry) => entry.group && !entry.group.includes(UNGROUPED_HEADING))
    .filter((entry) => !/^\s*-\s+\*\*.*\*\*\s+\[[^\]]+\]\s*$/.test(entry.title))
    .map((entry) => entry.title.trim());
  assert.deepEqual(untagged, [], "grouped entries carry a bracketed field tag");
});

test("every group heading names real data model sections", () => {
  const scopes = scopeNames();
  const unknown = [];
  for (const line of helpSection().split("\n")) {
    if (!line.startsWith("### ")) continue;
    const heading = line.slice(4).trim();
    const tag = heading.match(/\[([^\]]+)\]$/);
    if (!tag) {
      unknown.push(`${heading} (no section tag)`);
      continue;
    }
    if (tag[1].includes(UNGROUPED_HEADING) || tag[1] === "app only") continue;
    for (const scope of tag[1].split(",").map((s) => s.trim())) {
      if (!scopes.has(scope)) unknown.push(`${heading} (unknown scope ${scope})`);
    }
  }
  assert.deepEqual(unknown, [], "group tags are data model scopes");
});
