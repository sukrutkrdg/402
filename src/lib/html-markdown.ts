/**
 * HTML → Markdown for the page reader, without a DOM dependency.
 *
 * One forward pass over the tags. It runs on up to 2 MB of HTML from a stranger's
 * server, so every scan is bounded: no pattern here may look ahead without a limit.
 */

const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", mdash: "—", ndash: "–", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", bull: "•", middot: "·",
  copy: "©", reg: "®", trade: "™", deg: "°", euro: "€", pound: "£", yen: "¥", cent: "¢", times: "×",
  plusmn: "±", frac12: "½", rarr: "→", larr: "←", shy: "", zwnj: "", zwj: "",
};

/** Decode entities once, so `&amp;lt;` stays the text `&lt;`. Unknown or invalid ones are left as written. */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,9}));/gi, (m, dec, hex, name) => {
    if (name) return NAMED[name.toLowerCase()] ?? m;
    const cp = dec ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m;
  });
}

/** Their bodies are code or hidden fallback, never prose. */
const RAW = new Set(["script", "style", "noscript", "template", "svg", "canvas", "iframe", "textarea", "title"]);
/** Page furniture. Not `form`: some sites wrap the whole page in one. */
const FURNITURE = new Set(["nav", "footer", "aside", "button", "select", "dialog", "menu"]);
const FURNITURE_ROLES = new Set(["navigation", "banner", "contentinfo", "search", "complementary", "dialog", "menu"]);
const FURNITURE_CLASSES = new Set(["noprint", "navbox", "mw-editsection", "mw-portlet", "mw-jump-link", "sr-only", "visually-hidden"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const BLOCK = new Set([
  "address", "article", "blockquote", "body", "center", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption",
  "figure", "form", "header", "html", "main", "ol", "p", "section", "summary", "table", "tbody", "tfoot", "thead", "ul",
]);
const INLINE: Record<string, string> = { strong: "**", b: "**", em: "*", i: "*", code: "`", a: "" };
const MAX_TAG = 2_000;

interface Tag { name: string; close: boolean; attrs: string; end: number }

interface Scan { gt: (from: number) => number; budget: number }

/**
 * `gt` gives the next ">" from any point and remembers it, so a whole pass stays linear.
 * `budget` limits the characters spent on tags whose first ">" is inside a quoted value.
 */
function newScan(html: string): Scan {
  let at = -2;
  return {
    gt: (from) => (at === -1 || at >= from ? at : (at = html.indexOf(">", from))),
    budget: 5_000_000,
  };
}

/** Read the tag that starts at `i`, or null when the `<` is only a character. */
function readTag(html: string, i: number, scan: Scan): Tag | null {
  const head = /^<(\/?)([a-zA-Z][\w:-]{0,40})/.exec(html.slice(i, i + 48));
  if (!head) return null;
  const from = i + head[0].length;
  const limit = Math.min(html.length, from + MAX_TAG);
  const first = scan.gt(from);
  if (first < 0) return null;
  let end = -1;
  let quote = "";
  let k = first < limit && scan.budget > 0 ? from : limit;
  for (; k < limit; k++) {
    const c = html[k];
    if (quote) { if (c === quote) quote = ""; }
    else if ((c === '"' || c === "'") && html[k - 1] === "=") quote = c;
    else if (c === ">") { end = k; break; }
  }
  if (k > first) scan.budget -= k - first;
  // An unclosed quote, or a very long attribute: the next ">" is the best guess.
  if (end < 0) end = first;
  return { name: head[2].toLowerCase(), close: head[1] === "/", attrs: html.slice(from, Math.min(end, limit)), end: end + 1 };
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
}

function isFurniture(t: Tag): boolean {
  if (FURNITURE.has(t.name)) return true;
  if (!t.attrs || t.name === "html" || t.name === "body") return false;
  if (/(?:^|\s)hidden(?=\s|=|\/|$)/i.test(t.attrs) && attr(t.attrs, "hidden") !== "until-found") return true;
  const role = attr(t.attrs, "role");
  if (role && FURNITURE_ROLES.has(role.toLowerCase())) return true;
  return (attr(t.attrs, "class") ?? "").split(/\s+/).some((c) => FURNITURE_CLASSES.has(c));
}

/** Remove comments and the bodies of RAW elements. A missing end tag is remembered, so each is searched for once. */
function stripRaw(html: string): string {
  const out: string[] = [];
  const missing = new Set<string>();
  const open = /<!--|<(script|style|noscript|template|svg|canvas|iframe|textarea|title)\b/gi;
  let from = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const name = m[1]?.toLowerCase() ?? "!--";
    if (missing.has(name)) continue;
    const close = name === "!--" ? /-->/g : new RegExp(`</${name}\\s{0,20}>`, "gi");
    close.lastIndex = m.index + 4;
    const c = close.exec(html);
    if (!c) { missing.add(name); continue; }
    out.push(html.slice(from, m.index), " ");
    from = open.lastIndex = c.index + c[0].length;
  }
  out.push(html.slice(from));
  return out.join("");
}

/** The declared content region: <main>, or the only <article>. A list page has many articles, so there none is "the" one. */
function region(html: string): string | null {
  const slice = (name: string): string | null => {
    const a = html.search(new RegExp(`<${name}\\b`, "i"));
    if (a < 0) return null;
    let b = -1;
    for (const m of html.matchAll(new RegExp(`</${name}\\s{0,20}>`, "gi"))) b = m.index;
    return b > a && b - a > 400 ? html.slice(a, b) : null;
  };
  const articles = html.match(/<article\b/gi)?.length ?? 0;
  return (articles === 1 ? slice("article") : null) ?? slice("main");
}

interface Frame { tag: string; href: string | null; text: string }

function convert(html: string, baseUrl: string, dropFurniture: boolean): string {
  const lines: string[] = [];
  const lists: { ordered: boolean; n: number }[] = [];
  const frames: Frame[] = [];
  let line = "";
  let prefix = "";
  let quoteDepth = 0;
  let pre: string | null = null;
  let row: string[] | null = null;
  let rowHasHead = false;
  let skip = "";
  let depth = 0;

  const write = (s: string) => {
    if (frames.length) frames[frames.length - 1].text += s;
    else line += s;
  };
  const closeFrame = () => {
    const f = frames.pop()!;
    const t = f.text.replace(/\s+/g, " ");
    const core = t.trim();
    if (!core) return write(t ? " " : "");
    const mark = INLINE[f.tag];
    const body = f.tag === "a" ? (f.href ? `[${core.replace(/[[\]]/g, "\\$&")}](${f.href})` : core) : mark + core + mark;
    write((t.startsWith(" ") ? " " : "") + body + (t.endsWith(" ") ? " " : ""));
  };
  /** End the current line. Inside a table row, text stays in its cell. */
  const flush = (gap = false) => {
    // A card is <a><div><h3>…: the link goes to the first text inside it.
    const card = frames.find((f) => f.tag === "a" && f.href);
    const empty = !!card && frames.slice(frames.indexOf(card)).every((f) => !f.text.trim());
    while (frames.length) closeFrame();
    if (empty) frames.push({ tag: "a", href: card.href, text: "" });
    if (row) { write(" "); return; }
    const t = line.replace(/\s+/g, " ").trim();
    line = "";
    if (t) {
      lines.push("> ".repeat(Math.min(quoteDepth, 5)) + prefix + t);
      // Later lines of the same list item are indented under it, not new items.
      prefix = /^\s*(?:-|\d+\.) $/.test(prefix) ? " ".repeat(prefix.length) : /^\s*$/.test(prefix) ? prefix : "";
    }
    if (gap && lines.length && lines[lines.length - 1] !== "") lines.push("");
  };
  const link = (attrs: string): string | null => {
    const href = attr(attrs, "href");
    if (!href || href.startsWith("#")) return null;
    try {
      const u = new URL(href, baseUrl);
      return /^https?:$/.test(u.protocol) ? u.toString().replace(/\(/g, "%28").replace(/\)/g, "%29") : null;
    } catch { return null; }
  };

  const scan = newScan(html);
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    const text = html.slice(i, lt < 0 ? html.length : lt);
    if (text && !skip) {
      if (pre !== null) pre += decodeEntities(text);
      else write(decodeEntities(text).replace(/\s+/g, " "));
    }
    if (lt < 0) break;
    const t = readTag(html, lt, scan);
    if (!t) {
      // "<!doctype>" and "<?xml?>" are markup; any other "<" is text.
      const c = html[lt + 1];
      const e = c === "!" || c === "?" || c === "/" ? scan.gt(lt) : -1;
      if (e < 0 && !skip) { if (pre !== null) pre += "<"; else write("<"); }
      i = e < 0 ? lt + 1 : e + 1;
      continue;
    }
    i = t.end;
    const { name, close } = t;
    const isVoid = VOID.has(name) || (!close && t.attrs.endsWith("/") && !BLOCK.has(name) && !(name in INLINE));

    if (skip) {
      if (name === skip && !isVoid) depth += close ? -1 : 1;
      if (depth <= 0) skip = "";
      continue;
    }
    if (!close && !isVoid && (RAW.has(name) || (dropFurniture && isFurniture(t)))) {
      skip = name;
      depth = 1;
      write(" ");
      continue;
    }

    if (name === "pre") {
      if (!close && pre === null) { flush(true); pre = ""; }
      else if (close && pre !== null) {
        const code = pre.replace(/^\n+|\s+$/g, "");
        pre = null;
        if (row) line += code.replace(/\s+/g, " ");
        else if (code) lines.push("```", ...code.split("\n"), "```", "");
      }
    } else if (pre !== null) {
      if (name === "br") pre += "\n";
    } else if (/^h[1-6]$/.test(name)) {
      flush(true);
      prefix = close || row ? "" : "#".repeat(Number(name[1])) + " ";
    } else if (name === "br") flush();
    else if (name === "hr") { flush(true); if (!row) lines.push("---", ""); }
    else if (name === "ul" || name === "ol") {
      flush(close ? lists.length <= 1 : lists.length === 0);
      if (close) lists.pop();
      else lists.push({ ordered: name === "ol", n: 0 });
      prefix = "";
    } else if (name === "li") {
      flush();
      const l = lists[lists.length - 1];
      prefix = close || row ? "" : "  ".repeat(Math.min(Math.max(lists.length - 1, 0), 6)) + (l?.ordered ? `${++l.n}. ` : "- ");
    } else if (name === "tr") {
      if (row) {
        flush();
        if (line.trim()) row.push(line);
        line = "";
        const cells = row.map((c) => c.replace(/\s+/g, " ").trim());
        row = null;
        if (cells.filter(Boolean).length > 1) {
          const last = lines[lines.length - 1];
          if (last && !last.startsWith("| ") && !last.startsWith("| ---")) lines.push("");
          lines.push(`| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`);
          if (rowHasHead && !/^\|.*\|$/.test(lines[lines.length - 2] ?? "")) lines.push(`|${" --- |".repeat(cells.length)}`);
        } else if (cells.some(Boolean)) lines.push(cells.find(Boolean)!);
      } else flush();
      if (!close) { row = []; rowHasHead = false; line = ""; }
    } else if ((name === "td" || name === "th") && row) {
      while (frames.length) closeFrame();
      if (close) { row.push(line); line = ""; }
      else if (name === "th") rowHasHead = true;
    } else if (name === "blockquote") {
      flush(true);
      quoteDepth = Math.max(0, quoteDepth + (close ? -1 : 1));
    } else if (name in INLINE) {
      if (!close) {
        if (frames.length < 20) frames.push({ tag: name, href: name === "a" ? link(t.attrs) : null, text: "" });
      } else if (frames.some((f) => f.tag === name)) {
        while (frames[frames.length - 1].tag !== name) closeFrame();
        closeFrame();
      }
    } else if (BLOCK.has(name)) {
      // Inside a list item a paragraph is the item's own text, so no empty line.
      flush(lists.length === 0 && name !== "html" && name !== "body");
    }
  }
  if (pre) lines.push("```", ...pre.trim().split("\n"), "```");
  if (row) { const cells: string[] = row; row = null; line = [...cells, line].join(" "); }
  flush();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Markdown of the page's main content, with absolute links. */
export function htmlToMarkdown(html: string, baseUrl: string): string {
  const clean = stripRaw(html);
  const main = region(clean);
  const md = convert(main ?? clean, baseUrl, true);
  if (md.length >= 200) return md;
  // A site can put its whole text inside something that looks like furniture.
  const loose = convert(clean, baseUrl, false);
  return loose.length > 1_000 && loose.length > md.length * 5 ? loose : md || loose;
}
