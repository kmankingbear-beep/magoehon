import type { Book, ChatTurn, ChatMessage } from "./types";

/** おしゃべりの とちゅうの記録 */
export type ChatDraft = { messages: ChatMessage[]; memo: ChatTurn["memo"]; ready: boolean; choices: string[] };

/**
 * 動く場所によるちがい。
 * ここは公開アプリ(Vercel)用。Claudeの中で動くページでは claude-page/platform.ts に置きかわる。
 */
export type Platform = {
  /** AIに挿絵をかいてもらうか */
  aiImages: boolean;
  /** 手もとの写真や絵を ページに入れられるか */
  importImage: boolean;
  /** おしゃべりは声だけで進める(声が使えない端末では、文字の欄を出す) */
  voiceOnly: boolean;
  /** できた絵本に はじめのデザインをつける(aiImages が false のとき) */
  prepareBook?: (book: Book) => Book;
  /** PDFの保存のしかた。ないときは ふつうのダウンロード */
  savePdf?: (filename: string, data: Blob) => Promise<void>;
  /** おしゃべりの とちゅうを おぼえておく場所 */
  draft?: { load(): ChatDraft | null; save(d: ChatDraft): void; clear(): void };
};

export const platform: Platform = { aiImages: true, importImage: false, voiceOnly: false };
