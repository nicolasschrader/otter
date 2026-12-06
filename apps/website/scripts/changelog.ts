// Otter's changelog page (/mail/changelog/: every released note, the versions down the
// side). Reads notes and images directly from the repo's changelog/ directory and the
// current released version from apps/otter-desktop/package.json: notes written ahead of a
// release wait for it. Run by build.ts and dev.ts.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  type ChangelogEntry,
  changelogImageName,
  formatChangelogDate,
  parseChangelogEntry,
  releasedEntries,
} from "@otter/shared/changelog";
import { Marked, type Tokens } from "marked";

const notes = NodePath.resolve(import.meta.dirname, "../../../changelog");
const desktopPackage = NodePath.resolve(
  import.meta.dirname,
  "../../../apps/otter-desktop/package.json",
);

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Every released note, newest first (a malformed one throws). */
export function readChangelog(): ChangelogEntry[] {
  const { version: released } = JSON.parse(NodeFS.readFileSync(desktopPackage, "utf8")) as {
    version: string;
  };
  const entries = NodeFS.readdirSync(notes)
    .filter((name) => /^\d+\.\d+\.\d+\.md$/.test(name))
    .map((name) =>
      parseChangelogEntry(
        name.slice(0, -3),
        NodeFS.readFileSync(NodePath.join(notes, name), "utf8"),
      ),
    );
  return releasedEntries(entries, released);
}

/** An image on its own line becomes a figure, its alt text the caption. */
const figure = (image: Tokens.Image) => {
  const name = changelogImageName(image.href);
  const src = name ? `/mail/changelog/images/${name}` : image.href;
  return `<figure><img src="${escape(src)}" alt="${escape(image.text)}" loading="lazy" /><figcaption>${escape(image.text)}</figcaption></figure>\n`;
};

const markdown = new Marked({
  async: false,
  renderer: {
    paragraph({ tokens }) {
      const only = tokens.length === 1 ? tokens[0] : undefined;
      if (only?.type === "image") return figure(only as Tokens.Image);
      return `<p>${this.parser.parseInline(tokens)}</p>\n`;
    },
  },
});

/**
 * Writes <dist>/mail/changelog/index.html: every released note on one page, newest first,
 * with the versions down the side. Each note's anchor is its version (#0.5.17).
 */
export function writeChangelog(dist: string): void {
  const entries = readChangelog();
  const out = NodePath.join(dist, "mail", "changelog");
  NodeFS.mkdirSync(out, { recursive: true });
  NodeFS.cpSync(NodePath.join(notes, "images"), NodePath.join(out, "images"), {
    recursive: true,
  });

  const toc = entries
    .map(
      (e) =>
        `            <li><a href="#${e.version}"><span class="version">${escape(e.version)}</span> ${escape(e.title)}</a></li>`,
    )
    .join("\n");
  const notesHtml = entries
    .map(
      (e) => `          <article class="entry" id="${e.version}">
            <p class="meta"><a href="#${e.version}">${escape(e.version)}</a> · <time datetime="${e.date}">${formatChangelogDate(e.date)}</time></p>
            <h2>${escape(e.title)}</h2>
${markdown.parse(e.body.replace(/^## /gm, "### ")) as string}
          </article>`,
    )
    .join("\n");

  NodeFS.writeFileSync(
    NodePath.join(out, "index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Changelog · Otter</title>
    <meta name="description" content="What's new in Otter, release by release." />
    <link rel="icon" href="/favicon.ico" sizes="32x32" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="stylesheet" href="/style.css" />
    <script src="/site.js" defer></script>
  </head>
  <body class="landing" data-app="otter">
    <header class="top">
      <div class="wrap">
        <nav class="nav"></nav>
      </div>
    </header>

    <main class="page changelog">
      <div class="wrap">
        <header>
          <h1>Changelog</h1>
          <p>What's new in Otter, on the Mac, Linux and the web.</p>
        </header>
        <div class="changelog-layout">
          <nav class="toc" aria-label="Versions">
            <ol>
${toc}
            </ol>
          </nav>
          <div class="entries">
${notesHtml}
          </div>
        </div>
        <footer></footer>
      </div>
    </main>

    <script>
      // The side list follows the note being read: the last one whose top has
      // scrolled near the top of the window.
      (() => {
        const entries = [...document.querySelectorAll(".entry")];
        const links = [...document.querySelectorAll(".toc a")];
        const update = () => {
          // At the bottom of the page, the last note (it may never reach the top).
          const bottom = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
          const current = bottom
            ? entries.at(-1)
            : (entries.filter((e) => e.getBoundingClientRect().top < 160).pop() ?? entries[0]);
          for (const a of links) a.toggleAttribute("aria-current", a.hash === "#" + current?.id);
        };
        addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
        addEventListener("hashchange", update);
        update();
      })();
    </script>
  </body>
</html>
`,
  );
  console.log(`Mail changelog: ${entries.length} releases.`);
}
