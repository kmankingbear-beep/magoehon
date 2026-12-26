export type Memo = {
  /** 贈る人が ほんとうに体験したこと。物語の土台にする(まえに作った絵本にはない) */
  experience?: string;
  /** 主人公(お孫さんの名前や、動物など) */
  hero: string;
  /** 体験談を どんなおはなしにするか */
  adventure: string;
  /** 最後に伝えたい言葉 */
  message: string;
  /** 贈る人(例: おばあちゃん) */
  from: string;
  /** 贈る相手(例: はるとくん) */
  to: string;
  /** お孫さんの年齢や学年(例: 6さい、小学2年生)。漢字のレベルを決めるのに使う */
  age?: string;
  /** 自分でえらんだ漢字のレベル。ないときは age から決める */
  kanjiLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** お孫さんの好きなものなど、体験談のほかに物語へ入れたいこと */
  notes?: string;
  /** おしゃべりで決めた、おはなしのながれ(はじめ・なか・おわり) */
  outline?: string;
};

/** 絵本をつくりはじめられるか。体験談がない前の絵本も、作りなおせるようにする */
export function canMakeStory(m: Memo) {
  return Boolean(m.message.trim() && m.hero.trim() && (m.experience?.trim() || m.adventure.trim()));
}

export type ChatMessage = { role: "user" | "assistant"; text: string };
export type ChatTurn = {
  reply: string; memo: Memo; ready: boolean;
  /** AIが出したアイデア(画面にボタンで出す。えらんでも、自分で考えてもよい) */
  choices?: string[];
};

/** おしゃべりの最初の質問(AIを待たずにすぐ出す) */
export const CHAT_OPENING =
  "こんにちは。いっしょに 絵本を つくりましょう。あなたの 体験したことを おはなしに します。こどものころや 若いころの ことで、いまも よく おぼえている できごとは ありますか?";

export type ArtStyle = "watercolor" | "crayon" | "pastel";

export const ART_STYLES: { id: ArtStyle; label: string; prompt: string }[] = [
  {
    id: "watercolor",
    label: "やさしい水彩",
    prompt: "soft gentle watercolor children's picture book illustration, warm light, pastel tones",
  },
  {
    id: "crayon",
    label: "クレヨン",
    prompt: "hand-drawn crayon children's picture book illustration, cheerful, textured paper",
  },
  {
    id: "pastel",
    label: "ふんわりパステル",
    prompt: "fluffy soft pastel chalk children's picture book illustration, dreamy and cozy",
  },
];

/* ---------- ページのデザイン ---------- */

/** 挿絵のならべ方 */
export type ImageLayout = "top" | "bottom" | "full" | "left" | "right" | "none";
export const IMAGE_LAYOUTS: { id: ImageLayout; label: string }[] = [
  { id: "top", label: "絵が上" },
  { id: "bottom", label: "絵が下" },
  { id: "full", label: "絵いっぱい" },
  { id: "left", label: "絵が左" },
  { id: "right", label: "絵が右" },
  { id: "none", label: "絵なし" },
];

export type TextDecor = "none" | "plate" | "bubble" | "outline";
export const TEXT_DECORS: { id: TextDecor; label: string }[] = [
  { id: "none", label: "なし" },
  { id: "plate", label: "白い板" },
  { id: "bubble", label: "ふきだし" },
  { id: "outline", label: "ふちどり" },
];

export const TEXT_COLORS = ["#3d3027", "#ffffff", "#d93b3b", "#2f6fd6", "#2e8b57", "#e07a12", "#8e44ad"];
export const BG_COLORS = ["#fffaf0", "#fff1f4", "#eef7ff", "#effaea", "#fff8d6", "#f3ecff"];

/** 文字の箱。位置と長さは「仕上がりの大きさ」に対する割合(0〜1) */
export type TextBox = {
  id: string;
  /** body=本文 / title=題名 / from=だれから / to=だれへ / message=メッセージ / free=自由な文字(ふきだし等) */
  role: "body" | "title" | "from" | "to" | "message" | "free";
  /** role=free のときの文字 */
  text?: string;
  x: number;
  y: number;
  /** 1行の長さ(よこ書き=幅、たて書き=高さ)の割合 */
  len: number;
  /** 文字の大きさ(mm) */
  size: number;
  color: string;
  decor: TextDecor;
  vertical: boolean;
  bold?: boolean;
};

export type Sheet = {
  imageLayout: ImageLayout;
  bg: string;
  texts: TextBox[];
  /** 絵の大きさ(0.3〜1)。ない時はならべ方ごとの決まった大きさ */
  imageSize?: number;
};

export type Page = {
  text: string;
  /** 挿絵の場面説明(AIへの指示。英語) */
  scene: string;
  /** data URL(PNG/JPEG) */
  image?: string;
  imageIsDummy?: boolean;
  /** 描いた候補(この中から1枚えらぶ) */
  candidates?: string[];
  sheet?: Sheet;
};

export type Book = {
  id: string;
  title: string;
  memo: Memo;
  style: ArtStyle;
  storyPageCount: number;
  /** 登場人物の見た目(挿絵の一貫性のため。英語) */
  characterSheet: string;
  coverScene: string;
  /** 1冊分の絵の方針(英語) */
  artDirection?: string;
  /** 登場人物の設定画。全ページの見本にする */
  characterImage?: string;
  characterImageIsDummy?: boolean;
  coverCandidates?: string[];
  coverImage?: string;
  coverImageIsDummy?: boolean;
  pages: Page[];
  coverSheet?: Sheet;
  dedicationSheet?: Sheet;
  messageSheet?: Sheet;
  createdAt: number;
  updatedAt: number;
};

export type StoryResult = {
  title: string;
  characterSheet: string;
  coverScene: string;
  artDirection?: string;
  /** 贈る言葉を、漢字のレベルに合わせて書きなおしたもの */
  message?: string;
  pages: { text: string; scene: string }[];
};

export type ServerStatus = { textAI: boolean; imageAI: boolean };

/** 物語ページ数の選択肢。表紙・とびら・メッセージ・うら表紙の4ページを足すと 12/16/20 ページ */
export const STORY_PAGE_OPTIONS = [8, 12, 16];
export const EXTRA_PAGES = 4;
