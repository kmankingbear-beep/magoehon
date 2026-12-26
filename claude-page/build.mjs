/**
 * Claudeの中で動くページ(1枚のHTML)をつくる。 node claude-page/build.mjs → claude-page/dist/
 * 画面は公開アプリと同じ部品を使い、サーバーやブラウザ機能にたよる4つのファイルだけ置きかえる。
 */
import { build } from "esbuild";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const swap = new Map([
  ["src/lib/client.ts", "client.ts"],
  ["src/lib/platform.ts", "platform.ts"],
  ["src/components/useSpeech.ts", "useSpeech.ts"],
  ["src/components/useVoice.ts", "useVoice.ts"],
].map(([from, to]) => [path.join(root, from), path.join(here, to)]));

const out = await build({
  entryPoints: [path.join(here, "main.tsx")],
  bundle: true, write: false, minify: true, format: "iife", target: "es2022", jsx: "automatic", charset: "utf8",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "swap",
    setup(b) {
      b.onResolve({ filter: /^(@\/|\.\/use)/ }, (a) => {
        const p = a.path.startsWith("@/") ? path.join(root, "src", a.path.slice(2)) : path.join(a.resolveDir, a.path);
        return b.resolve("./" + path.relative(root, p), { resolveDir: root, kind: a.kind }).then((r) =>
          r.errors.length ? r : { path: swap.get(r.path) ?? r.path });
      });
    },
  }],
});
const js = out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")
  // 公開のときの検査で「文字化け」とまちがえられる文字は、記号の書き方にする
  .replaceAll("\uFFFD", "\\uFFFD");
const css = (await readFile(path.join(root, "src/app/globals.css"), "utf8")).replaceAll('url("/fonts/', 'url("fonts/');
const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>まごえほん(試作)</title>
<meta name="claude:search" content="おじいちゃん・おばあちゃんが、Claudeとおしゃべりしながら自分の体験談をお孫さんへの絵本にするページ。文章の生成と手直し、写真の取りこみ、文字の大きさや場所の調整、A5よこの印刷用PDFの保存ができる。絵の生成はしない。クリーム色の画面に大きな文字とボタン。">
<style>${css}
:root { color-scheme: light; }</style></head>
<body><div id="root"></div><script>${js}</script></body></html>
`;
const dist = path.join(here, "dist");
await mkdir(path.join(dist, "fonts"), { recursive: true });
await writeFile(path.join(dist, "index.html"), html);
await cp(path.join(root, "public/fonts"), path.join(dist, "fonts"), { recursive: true });
console.log("claude-page/dist/index.html", Math.round(html.length / 1024), "KB");
