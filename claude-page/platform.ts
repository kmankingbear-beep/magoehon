/** src/lib/platform.ts の代わり。Claudeの中で動くページ用 */
import { defaultPageSheet, defaultCoverSheet } from "../src/lib/design";
import type { ChatDraft, Platform } from "../src/lib/platform";
import { BG_COLORS, type Book } from "../src/lib/types";

const DRAFT = "magoehon:chat-draft";

/** 絵がないので、文章を大きく まんなかに置き、紙の色を ページごとに かえる */
function prepareBook(book: Book): Book {
  const cover = defaultCoverSheet();
  return {
    ...book,
    coverSheet: {
      ...cover, imageLayout: "none", bg: "#fff8d6",
      texts: cover.texts.map((t) => (t.role === "title" ? { ...t, y: 0.36, size: 13, decor: "none" } : { ...t, y: 0.74, size: 6, decor: "none" })),
    },
    pages: book.pages.map((p, i) => {
      const s = defaultPageSheet();
      return {
        ...p,
        sheet: { ...s, imageLayout: "none", bg: BG_COLORS[i % BG_COLORS.length], texts: s.texts.map((t) => ({ ...t, x: 0.1, y: 0.32, len: 0.8, size: 8, decor: "none" })) },
      };
    }),
  };
}

async function savePdf(filename: string, data: Blob) {
  const downloads = await window.claude?.use("downloads");
  if (!downloads) throw new Error("ここでは 保存できません。パソコンの ブラウザで このページを 開いてください。");
  try {
    await downloads.save({ filename: filename.replace(/[\\/:*?"<>|]/g, " "), data });
  } catch (e) {
    const code = (e as { code?: string })?.code;
    throw new Error(code === "declined" ? "保存を とりやめました。" : "保存できませんでした。すこし待ってから もう一度 おしてください。");
  }
}

export const platform: Platform = {
  aiImages: false,
  importImage: true,
  voiceOnly: true,
  prepareBook,
  savePdf,
  draft: {
    load() {
      try {
        const d = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as ChatDraft | null;
        return d && Array.isArray(d.messages) ? d : null;
      } catch { return null; }
    },
    save(d) { try { localStorage.setItem(DRAFT, JSON.stringify(d)); } catch { /* おぼえられなくても つづける */ } },
    clear() { try { localStorage.removeItem(DRAFT); } catch { /* 同上 */ } },
  },
};
