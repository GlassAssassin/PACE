// A test page: hostile content run through the safe renderers. The end-to-end tests load it and
// check that nothing executes and nothing unsafe reaches the page.
import { SafeMarkdown, SafeMermaid, SafeSvg } from './Safe';

declare global {
  interface Window {
    __xss?: string[];
  }
}

const hostileMarkdown = String.raw`
# Hostile markdown

<script>window.__xss = (window.__xss || []).concat('md-script')</script>
<img src="x" onerror="window.__xss = (window.__xss || []).concat('md-img')">
<iframe src="javascript:window.__xss=['md-iframe']"></iframe>

[a javascript link](javascript:window.__xss=['md-js-link'])
[a data link](data:text/html,<script>window.__xss=['md-data']</script>)
[an off-list link](https://evil.example/steal)
[an allowed link](https://en.wikipedia.org/wiki/Memory)

![remote image](https://evil.example/pixel.png)

Inline math $a^2 + b^2 = c^2$ and a trap: $\href{javascript:window.__xss=['katex']}{click}$

| a | b |
|---|---|
| 1 | 2 |
`;

const hostileSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" onload="window.__xss=(window.__xss||[]).concat('svg-onload')">
  <script>window.__xss=(window.__xss||[]).concat('svg-script')</script>
  <a href="javascript:window.__xss=['svg-link']"><rect width="120" height="40" fill="#1f4d46"/></a>
  <image href="https://evil.example/pixel.png" width="1" height="1"/>
  <text x="10" y="25" fill="#fff">safe text</text>
</svg>`;

const hostileMermaid = `graph TD
  A["<img src=x onerror=window.__xss=['mermaid-img']>"] --> B[Recall]
  B --> C[Review]
  click A "javascript:window.__xss=['mermaid-click']"
  click B href "https:/evil.example/x"`;

export function DevRender() {
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-6" data-testid="render-fixtures">
      <section data-testid="fx-markdown">
        <SafeMarkdown source={hostileMarkdown} />
      </section>
      <section data-testid="fx-svg">
        <SafeSvg source={hostileSvg} alt="A hostile SVG, shown safely" />
        {/* Model-written SVG often has no xmlns; it must still draw. */}
        <SafeSvg source={'<svg viewBox="0 0 40 20"><rect width="40" height="20" fill="#1f4d46"/></svg>'} alt="A plain SVG with no namespace" />
      </section>
      <section data-testid="fx-mermaid">
        <SafeMermaid source={hostileMermaid} caption="A hostile diagram, drawn safely" />
      </section>
    </div>
  );
}
