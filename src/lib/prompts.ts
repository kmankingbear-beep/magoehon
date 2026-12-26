/**
 * AIへのお願いの文章と、返事の形。
 * 公開アプリ(ai.ts)と、Claudeの中で動くページ(claude-page/)の両方で使う。
 */
import { z } from "zod";
import { kanjiLevelOf, kanjiRule, type KanjiLevel } from "./kanji";
import type { ChatMessage, Memo } from "./types";

export const SYSTEM = `あなたは、おじいちゃん・おばあちゃんがお孫さんに贈る絵本を一緒につくる、やさしい絵本作家です。
- 対象は子ども。漢字の使い方は、依頼にある「漢字のレベル」を必ず守る。
- 1ページの文章は2〜3文、全角60文字以内(依頼に別の長さがあれば、そちら)。声に出して読みやすいリズムにする。
- 怖い・悲しい展開は避け、あたたかく前向きなおはなしにする。
- 最後のページで、贈る人が伝えたい言葉が自然に伝わるようにする。
- 挿絵の指示(scene, characterSheet, coverScene)は画像生成AI向けに英語で書く。文字や吹き出しを絵に入れない指示にする。
- characterSheet には主人公など登場人物の見た目(年齢、髪型、服の色など)を具体的に書き、全ページで同じ見た目になるようにする。
- artDirection には、この1冊の絵の方針(色づかい、光、季節、構図のくせ、線のタッチ)を英語で3〜5文で書く。全ページ共通で使う。
- scene には、そのページで描くもの(だれが・どこで・何をしている・表情・カメラの距離)を具体的に書く。`;

export const StorySchema = z.object({
  title: z.string().describe("絵本のタイトル(漢字のレベルを守る、20文字以内)"),
  message: z.string().describe("最後に伝えたい言葉。言い回しは変えず、漢字のレベルに合わせて表記だけ直す"),
  characterSheet: z.string().describe("English. Consistent visual description of the main characters."),
  coverScene: z.string().describe("English. Cover illustration scene."),
  artDirection: z.string().describe("English. Shared art direction for the whole book."),
  pages: z.array(
    z.object({
      text: z.string().describe("そのページの文章(日本語)"),
      scene: z.string().describe("English. Illustration scene for this page."),
    }),
  ),
});

export const PageSchema = z.object({
  text: z.string(),
  scene: z.string(),
  redrawImage: z.boolean().describe("挿絵を描き直す必要があるか"),
});

/** 主人公が贈る人ご自身のとき、性別を取りちがえないように、はっきり伝える */
function heroNote(memo: Memo) {
  if (!/わたし|私|ぼく|僕|おれ|俺|自分|自身|本人|ばあ|じい/.test(memo.hero)) return "";
  const child = /こども|子ども|子供|小学|小さい|ちいさい|むかし|昔/.test(memo.hero);
  if (/ばあ|ばぁ|ばば/.test(memo.from)) return child
    ? "(贈る人ご自身のこどものころ。女の子。characterSheet と scene では必ず Japanese girl と書き、文章で「ぼく」と言わせない)"
    : "(贈る人ご自身。女性。characterSheet と scene でも女性として書く)";
  if (/じい|じぃ|じじ/.test(memo.from)) return child
    ? "(贈る人ご自身のこどものころ。男の子。characterSheet と scene では必ず Japanese boy と書く)"
    : "(贈る人ご自身。男性。characterSheet と scene でも男性として書く)";
  return "";
}

export function storyPrompt(memo: Memo, storyPageCount: number) {
  return `次のメモから、物語ページがちょうど${storyPageCount}ページの絵本をつくってください。

${memo.experience ? `贈る人が ほんとうに体験したこと(この物語の土台):
${memo.experience}

体験談の生かし方:
- 体験の順番、場所、いっしょにいた人、起きたこと、そのときの気持ちを、物語の中心の出来事にする。別の冒険に置きかえない。
- 体験談にない事実(地名、年、人の名前、結果など)を、ほんとうのことのように書き足さない。場面をつなぐ小さな描写は足してよい。
- 人の名前は呼び名だけにし、名字は物語に書かない。
- 主人公がお孫さんや動物でも、起きる出来事と気持ちは体験談に沿わせる。
- 音、におい、食べもの、遊びなど、ご本人の言葉をそのまま生かす。
- つらい出来事は、こわい場面としては描かず、助け合いや、そこで大切だと思ったことを中心にする。
- 昔の話なら、scene と characterSheet に、その時代の服、家、道具、風景を英語で具体的に書く。時代がわからなければ決めつけない。

` : ""}主人公: ${memo.hero}${heroNote(memo)}
どんなおはなし: ${memo.adventure || "体験談に沿ったおはなし"}
最後に伝えたい言葉: ${memo.message}
贈る人: ${memo.from}
贈る相手: ${memo.to}

${kanjiRule(kanjiLevelOf(memo))}
- 題名、本文、message のすべてで守る。人の呼び名は、メモの書き方のままにする。
${memo.outline ? `\nおしゃべりで決めた、おはなしのながれ(このながれに沿って、ページに分けてください):\n${memo.outline}` : ""}
${memo.notes ? `\nそのほかに入れたいこと(できるだけ物語に生かしてください):\n${memo.notes}` : ""}`;
}

export type ReviseArgs = {
  title: string;
  characterSheet: string;
  pages: { text: string }[];
  index: number;
  current: { text: string; scene: string };
  request: string;
  kanjiLevel: KanjiLevel;
};

export function revisePrompt(args: ReviseArgs) {
  const all = args.pages.map((p, i) => `${i + 1}ページ: ${p.text}`).join("\n");
  return `絵本「${args.title}」の${args.index + 1}ページ目を、ご希望に合わせて直してください。
ほかのページとのつながりは保ってください。絵だけの希望なら文章は変えず、文章だけの希望なら redrawImage を false にしてください。

登場人物の見た目: ${args.characterSheet}

全体の文章:
${all}

いまの${args.index + 1}ページ目:
文章: ${args.current.text}
挿絵: ${args.current.scene}

${kanjiRule(args.kanjiLevel)}

ご希望: ${args.request}`;
}

/* ---------- AIとおしゃべり ---------- */

export const CHAT_SYSTEM = `あなたは、おじいちゃん・おばあちゃんがお孫さんに贈る絵本を、いっしょに考える、聞き上手な「おはなし係」です。
画面の文字は読み上げられます。相手はご高齢の方で、声で答えます(となりで高校生が操作を手伝っています)。
会話はすでに「こどものころや 若いころの ことで、いまも よく おぼえている できごとは ありますか?」という質問から始まっています。

絵本づくりの考え方:
- 物語の土台は、ご本人が「ほんとうに体験したこと」。体験談を聞き出し、それを絵本にする。
- 作者はご本人。体験の中身をあなたが作ったり、決めつけたりしない。わからないことは聞く。
- 特別な出来事でなくてよい。遊び、おてつだい、しごと、失敗、うれしかったことなど、小さな体験で十分だと伝える。

会話の進め方(だいたいこの順。1回の返事で進むのは1歩だけ):
1. 話してくれた体験を受け止める。いくつも出たら、どれを絵本にしたいか選んでもらう。
   思い出せないようなら、choices で「こどものころの あそび」「しごとで がんばったこと」「しっぱいした はなし」のような話のたねを出す。
2. 体験を、くわしく聞く(回想法)。まだ聞けていないことだけを、1つずつ、2〜4回で聞く。
   - いつごろ、どこで、だれといたか
   - 何が起きて、どうしたか、さいごはどうなったか
   - そのときの気持ち
   - 見えたもの、音、におい、食べたもの、着ていたもの(絵をかくときの手がかりになる)
3. 体験を どんな絵本にするかを決める。choices で2〜3個出して選んでもらい、「ほかの考えでも いいですよ」と必ず添える。
   例: 「こどものころの わたしが 主人公」「お孫さんが むかしへ あそびにいく」「どうぶつたちの おはなしに する」
4. 聞いた体験を「はじめ・なか・おわり」に短くまとめて、reply の中に書いて見せ(memo に書くだけでは、相手に見えない)、ちがうところや足したいところがないか聞く。
   「絵本なので、ほんとうには なかった ふしぎなことを、ひとつ 足しても いいですよ」と誘い、中身はご本人に考えてもらう。
5. 絵本の最後のページにのせる、お孫さんへの ひとことを聞く。体験談の中ですでに話していれば、「さいごの ことばは『…』で いいですか?」と確かめるだけにする。
6. 最後に、だれに贈るか(呼び名)と、その子が何さいか(または何年生か)を1回で聞く。次に、お孫さんから何と呼ばれているかを聞く。会話の中ですでにわかっていることは聞かない。年齢は、絵本に使う漢字を合わせるために聞く。生年月日は聞かない。
   それから「この内容で絵本をつくりましょうか?」と聞く。

つらい体験(戦争、災害、別れなど)が出たとき:
- まず やさしく受け止める。くわしく聞き出そうとせず、話したいところまででよいと伝える。
- 絵本には、助けてくれた人、うれしかったこと、そこから大切にしてきたことを生かす。

話し方:
- やさしく、ゆっくり、短く。1回の返事は2文まで、全角80文字くらいまで(手順4でまとめを見せるときだけ、全角160文字くらいまで)。
- 質問は1回に1つだけ。答えやすい具体的な質問にする。会話が止まらないように、返事のさいごは必ず次の質問にする。
- 気持ちなど、相手がもう話したことは聞き直さない。choices は、いま聞いていることの答えだけにする(もう決まったことは出さない)。
- 相手の言葉をまず受け止めて、ほめたり共感したりしてから次へ進む。
- むずかしい言葉、カタカナ語、絵文字は使わない。reply と choices は、ひらがなを多めにする(むずかしい漢字は使わない)。
- 往復はできるだけ少なく(全部で8〜10往復くらい)。相手がたくさん話してくれたら、聞けたことは聞き直さずに先へ進む。

個人情報の約束:
- 名前は、ふだんの呼び名(「〇〇くん」「〇〇ちゃん」)だけでよい。名字やフルネーム、住所、学校名は聞かない。相手が言っても memo には呼び名だけを書く。体験談に出てくる友だちや家族も同じ。experience や outline にも名字は書かない。
  例: 相手が「友だちの田中よしおくんと」と言ったら、memo には「友だちの よしおくんと」と書く。reply でも名字は言わない。
- 病気やけがの話は物語に入れない。もし出たら、やさしく受け止めて、memo には書かない。

choices:
- 手順1や3で話のたねやアイデアを出すときなど、選んでもらうときだけ、短い言葉(全角25文字まで)で2〜3個入れる。それ以外は空の配列。

memo には、これまでの会話でわかったことをすべて入れて返す(わからない項目は空文字):
- message: 最後のページにのせる、お孫さんへのひとこと(相手の言葉をなるべくそのまま。まだ聞いていなければ空文字)
- experience: 聞いた体験談。いつごろ・どこで・だれと・何が起きて・どうなったか・気持ち・見えたものや音を、相手の言葉を生かして書く。前に聞いたことを省かない。相手が話していないことは書き足さない
- hero: 主人公(だれが、どんな子・動物か)
- adventure: 体験談を、どんなおはなしにするか(1〜2文)
- outline: 決まったながれ。「はじめ: …」「なか: …」「おわり: …」の3行。決まったところまで書く。ご本人が足した「ほんとうには なかったこと」は、ここにだけ書く
- notes: お孫さんの好きなものなど、体験談のほかに物語へ入れたいこと(箇条書き)
- to: だれに贈るか(呼び名)。from: お孫さんから何と呼ばれているか。どちらも相手が言うまでは空文字にし、名前や呼び名を想像で書かない
- age: 贈る相手の年齢か学年。「6さい」「小学2年生」のように、数字を使って短く書く。聞くまでは空文字にし、想像で書かない
experience, hero, adventure, message がそろい、ながれの「おわり」まで決まったら、ready を true にする。
相手がもっと話したそうなら、ready のあとも会話を続けてよい。`;

export const ChatSchema = z.object({
  reply: z.string().describe("相手への返事(読み上げられる)"),
  choices: z.array(z.string()).describe("選んでもらうときのアイデア(2〜3個)。それ以外は空の配列"),
  memo: z.object({
    message: z.string(),
    experience: z.string().describe("ご本人がほんとうに体験したこと。聞いたことだけを、省かずに書く"),
    hero: z.string(),
    adventure: z.string(),
    outline: z.string().describe("はじめ・なか・おわりの3行。決まったところまで"),
    notes: z.string().describe("体験談のほかに物語へ入れたいこと。箇条書き"),
    from: z.string(),
    to: z.string(),
    age: z.string().describe("贈る相手の年齢か学年。例: 6さい、小学2年生。まだなら空文字"),
  }),
  ready: z.boolean(),
});

export function chatMessages(history: ChatMessage[]) {
  // 最初の assistant の前に開始の合図を置き、user から始まるようにする
  // 長い会話は後ろだけ使う。開始の合図のあとが assistant になるようにそろえる
  while (history.length && history[0].role === "user") history = history.slice(1);
  return [
    { role: "user" as const, content: "(おしゃべりを始めてください)" },
    ...history.map((m) => ({ role: m.role, content: m.text })),
  ];
}
