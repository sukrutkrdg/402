import { describe, it, expect } from "vitest";
import { decodeEntities, htmlToMarkdown } from "@/lib/html-markdown";

const md = (html: string) => htmlToMarkdown(html, "https://site.example/blog/post");

describe("htmlToMarkdown", () => {
  it("keeps headings, emphasis, links and code", () => {
    expect(md(`<body><h1>Title</h1><p>Read <strong>this</strong> and <em>that</em>, see <a href="/docs">the docs</a> or <code>npm i</code>.</p></body>`)).toBe(
      "# Title\n\nRead **this** and *that*, see [the docs](https://site.example/docs) or `npm i`.",
    );
  });

  it("writes nested and numbered lists", () => {
    expect(md("<ul><li>One<ul><li>Inner</li></ul></li><li><p>Two</p></li></ul><ol><li>A</li><li>B</li></ol>")).toBe(
      "- One\n  - Inner\n- Two\n\n1. A\n2. B",
    );
  });

  it("writes tables, and keeps pre blocks as they are", () => {
    expect(md("<table><tr><th>Name</th><th>Price</th></tr><tr><td>A | B</td><td><p>$1</p></td></tr></table>")).toBe(
      "| Name | Price |\n| --- | --- |\n| A \\| B | $1 |",
    );
    expect(md("<pre><code>if (a &lt; b) {\n  go();\n}</code></pre>")).toBe("```\nif (a < b) {\n  go();\n}\n```");
  });

  it("keeps the link of a card that wraps blocks, once", () => {
    expect(md(`<a href="/a"><div><img src="x.png"><h3>Story</h3><p>Summary</p></div></a><p>Next</p>`)).toBe(
      "### [Story](https://site.example/a)\n\nSummary\n\nNext",
    );
  });

  it("drops furniture, also inside <main>", () => {
    const body = "Real story text. ".repeat(40);
    const out = md(`<body><nav>Menu</nav><main><header><div class="mw-portlet x">213 languages</div><h1>Coffee</h1></header>
      <aside>Ads</aside><div role="navigation">Crumbs</div><p hidden>ghost</p><p>${body}</p></main><footer>Legal</footer><script>var x="<p>no</p>"</script></body>`);
    expect(out).toContain("# Coffee");
    expect(out).toContain("Real story text.");
    expect(out).not.toMatch(/Menu|languages|Ads|Crumbs|ghost|Legal|no/);
  });

  it("does not mistake the first card of a list page for the article", () => {
    const card = (n: number) => `<article><h2>Post ${n}</h2><p>${"words ".repeat(100)}</p></article>`;
    const out = md(`<body>${card(1)}${card(2)}</body>`);
    expect(out).toContain("## Post 1");
    expect(out).toContain("## Post 2");
  });

  it("falls back when a site wraps its whole text in furniture", () => {
    expect(md(`<body><aside><p>${"Only copy. ".repeat(200)}</p></aside></body>`)).toContain("Only copy.");
  });

  it("never emits script links, and leaves odd markup readable", () => {
    const out = md(`<p><a href="javascript:alert(1)">click</a> 3 < 5 <a title="a > b" href="https://ok.example/x(1)">ok</a> <b>open`);
    expect(out).toBe("click 3 < 5 [ok](https://ok.example/x%281%29) **open**");
  });

  it("decodes entities once and survives invalid ones", () => {
    expect(decodeEntities("&amp;lt; &#39; &rsquo; &#9999999; &#xD800; &nope;")).toBe("&lt; ' ’ &#9999999; &#xD800; &nope;");
  });

  it("stays fast on hostile input", () => {
    const n = 2_000_000;
    for (const s of ["<", "<a ", "<!", '<a x="', '<a x=">" ', "<script>", "<!--", "<b>", "<li>", "<ul><li>", "<td>", "<tr><td>", "</main>", "&#", "<main><article>", "<nav>", " \n"]) {
      const t0 = performance.now();
      htmlToMarkdown(s.repeat(Math.ceil(n / s.length)) + ">", "https://site.example/");
      expect(performance.now() - t0, JSON.stringify(s)).toBeLessThan(4_000);
    }
  }, 60_000);
});
