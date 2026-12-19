// Post-build checks for the static website: every page exists, every link
// resolves, external links open safely, fonts are self-hosted without a
// serif fallback, the source stays free of forbidden effects and emoji, and
// the metadata files are present. Fails with what failed and what to do.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(WEB_DIR, "out");
const SRC_DIR = join(WEB_DIR, "src");

const problems = [];
function problem(message) {
  problems.push(message);
}

function walk(directory, suffix) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full, suffix));
    } else if (suffix === undefined || entry.name.endsWith(suffix)) {
      files.push(full);
    }
  }
  return files;
}

if (!existsSync(OUT_DIR)) {
  console.error("apps/web/out does not exist. Run pnpm web:build first.");
  process.exit(1);
}

// 1. Every page, and /demo/[number] for each record, exists in out.
const snapshot = JSON.parse(readFileSync(join(WEB_DIR, "data", "snapshot.json"), "utf8"));
const requiredPages = ["index.html", "demo.html", "results.html", "docs.html", "404.html"];
for (const page of requiredPages) {
  if (!existsSync(join(OUT_DIR, page))) {
    problem(`out/${page} is missing. Run pnpm web:build again.`);
  }
}
for (const record of snapshot.records) {
  const candidate = join(OUT_DIR, "demo", `${record.number}.html`);
  const directory = join(OUT_DIR, "demo", String(record.number), "index.html");
  if (!existsSync(candidate) && !existsSync(directory)) {
    problem(
      `out/demo/${record.number}.html is missing for record ${record.number}. Run pnpm web:build again.`,
    );
  }
}

// 2 and 3. Every internal href resolves and every anchor exists; external
// links carry target and rel, internal links never carry target.
function resolvePage(href, fromFile) {
  const withoutHash = href.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  if (withoutQuery === "") {
    return fromFile;
  }
  const base = withoutQuery.startsWith("/")
    ? join(OUT_DIR, withoutQuery)
    : join(dirname(fromFile), withoutQuery);
  const candidates = withoutQuery.endsWith("/")
    ? [join(base, "index.html")]
    : [base, `${base}.html`, join(base, "index.html")];
  return (
    candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
  );
}

function attribute(tag, name) {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return match === null ? null : (match[1] ?? "");
}

const htmlFiles = walk(OUT_DIR, ".html");
const idsByFile = new Map();
function idsOf(file) {
  let ids = idsByFile.get(file);
  if (ids === undefined) {
    const html = readFileSync(file, "utf8");
    ids = new Set();
    for (const match of html.matchAll(/\sid="([^"]+)"/g)) {
      ids.add(match[1]);
    }
    idsByFile.set(file, ids);
  }
  return ids;
}

let linkCount = 0;
for (const file of htmlFiles) {
  const html = readFileSync(file, "utf8");
  const pageName = relative(OUT_DIR, file);
  for (const match of html.matchAll(/<a\b[^>]*>/g)) {
    const tag = match[0];
    const href = attribute(tag, "href");
    if (href === null) {
      continue;
    }
    linkCount += 1;
    const target = attribute(tag, "target");
    const rel = attribute(tag, "rel") ?? "";
    if (/^https?:\/\//.test(href)) {
      if (target !== "_blank") {
        problem(
          `${pageName}: external link ${href} has no target="_blank". Use the Link component.`,
        );
      }
      const relTokens = rel.split(/\s+/);
      if (!relTokens.includes("noopener") || !relTokens.includes("noreferrer")) {
        problem(
          `${pageName}: external link ${href} has rel="${rel}", expected noopener noreferrer. Use the Link component.`,
        );
      }
      continue;
    }
    if (target !== null) {
      problem(
        `${pageName}: internal link ${href} has target="${target}". Use the Link component so internal links stay in the same tab.`,
      );
    }
    const resolved = resolvePage(href, file);
    if (resolved === null) {
      problem(`${pageName}: internal link ${href} does not resolve to an exported page or file.`);
      continue;
    }
    const hash = href.split("#")[1];
    if (hash !== undefined && hash !== "" && resolved.endsWith(".html")) {
      if (!idsOf(resolved).has(hash)) {
        problem(`${pageName}: anchor #${hash} does not exist on ${relative(OUT_DIR, resolved)}.`);
      }
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*>/g)) {
    const tag = match[0];
    const href = attribute(tag, "href");
    if (href === null || /^https?:\/\//.test(href) || !href.startsWith("/")) {
      continue;
    }
    const resolved = resolvePage(href, file);
    if (resolved === null) {
      problem(`${pageName}: linked asset ${href} does not exist in out.`);
    }
  }
}

// 4. The exported CSS self-hosts Geist and Geist Mono and never falls back to serif.
const cssFiles = walk(OUT_DIR, ".css");
const css = cssFiles.map((file) => readFileSync(file, "utf8")).join("\n");
if (cssFiles.length === 0) {
  problem("out contains no CSS files. Run pnpm web:build again.");
}
if (!/@font-face\s*\{[^}]*font-family:\s*["']?Geist["']?\s*[;}]/.test(css)) {
  problem('out CSS has no @font-face for "Geist". Check the next/font setup in app/layout.tsx.');
}
if (!/@font-face\s*\{[^}]*font-family:\s*["']?Geist Mono["']?\s*[;}]/.test(css)) {
  problem(
    'out CSS has no @font-face for "Geist Mono". Check the next/font setup in app/layout.tsx.',
  );
}
for (const match of css.matchAll(/font-family\s*:\s*([^;}]+)/g)) {
  const families = (match[1] ?? "").split(",").map((family) =>
    family
      .trim()
      .replace(/^["']|["']$/g, "")
      .toLowerCase(),
  );
  for (const family of families) {
    if (family === "serif" || family === "ui-serif" || family.startsWith("serif")) {
      problem(
        `out CSS declares a serif font fallback: font-family: ${match[1]?.trim()}. Use the sans or mono stacks from tokens.css.`,
      );
    }
  }
}

// 5. No gradient, backdrop-filter or emoji in the apps/web source that
// ships (tests may name the forbidden words in their assertions).
const sourceFiles = walk(SRC_DIR, undefined).filter(
  (file) => !file.endsWith(".test.ts") && !file.endsWith(".test.tsx"),
);
const emojiPattern = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
for (const file of sourceFiles) {
  const text = readFileSync(file, "utf8");
  const name = relative(WEB_DIR, file);
  if (/gradient/i.test(text)) {
    problem(`${name}: contains the word gradient. Gradients are forbidden on the site.`);
  }
  if (/backdrop-filter/i.test(text)) {
    problem(`${name}: contains backdrop-filter. Blur and glass effects are forbidden on the site.`);
  }
  if (emojiPattern.test(text)) {
    problem(`${name}: contains an emoji. Emoji are forbidden anywhere in the repository.`);
  }
}

// 6. Every exported page declares a mobile viewport, so narrow devices lay
// out at their own width instead of a zoomed-out desktop frame.
for (const file of htmlFiles) {
  const html = readFileSync(file, "utf8");
  const pageName = relative(OUT_DIR, file);
  if (!/<meta name="viewport" content="width=device-width/.test(html)) {
    problem(
      `${pageName}: the viewport meta tag is missing. Export a viewport with width=device-width so phones render at their own width.`,
    );
  }
}

// 7. The page frame stays fluid: no rule targeting the frame may fix its
// width or minimum width at 1280px, or narrow viewports scroll sideways.
for (const file of cssFiles) {
  const text = readFileSync(file, "utf8");
  const pageName = relative(OUT_DIR, file);
  for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1] ?? "";
    const declarations = match[2] ?? "";
    if (!/\.frame\b/.test(selector)) {
      continue;
    }
    if (/(?:^|;)\s*(?:min-)?width:\s*1280px/.test(declarations)) {
      problem(
        `${pageName}: rule "${selector.trim()}" fixes the page frame's width or min-width at 1280px. Keep the frame fluid with max-width so narrow screens never scroll sideways.`,
      );
    }
  }
}

// 8. Metadata files exist.
for (const file of ["sitemap.xml", "robots.txt", "icon.svg", "favicon-32.png", "favicon-180.png"]) {
  if (!existsSync(join(OUT_DIR, file))) {
    problem(`out/${file} is missing. Run pnpm web:build again.`);
  }
}
const openGraphImage = readdirSync(OUT_DIR).find((name) => name.startsWith("opengraph-image"));
if (openGraphImage === undefined) {
  problem("out/opengraph-image is missing. Check app/opengraph-image.tsx and rebuild.");
}

if (problems.length > 0) {
  console.error(
    `web:check failed with ${problems.length} problem${problems.length === 1 ? "" : "s"}:`,
  );
  for (const message of problems) {
    console.error(`- ${message}`);
  }
  process.exit(1);
}
console.log(
  `web:check passed: ${htmlFiles.length} HTML files, ${linkCount} links, ${cssFiles.length} CSS files, ${snapshot.records.length} records, metadata files present.`,
);
