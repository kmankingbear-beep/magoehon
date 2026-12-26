import { CHAT_OPENING, type ChatMessage, type ChatTurn, type Memo, type StoryResult } from "./types";

/** AIのキーがないときに使う、おためし用の物語。メモの言葉をはめこんで作る。 */
export function demoStory(memo: Memo, storyPageCount: number): StoryResult {
  const hero = memo.hero.trim() || "ちいさな くま";
  const adv = memo.adventure.trim() || "もりへ ぼうけんに でかける";
  const experience = (memo.experience ?? "").split(/[。\n]+/).map((t) => t.trim()).filter(Boolean);
  const msg = memo.message.trim() || "あなたが だいすきだよ";
  // 体験談があれば、その言葉を順番にページへ分ける
  const lines = experience.length ? [
    `これは、${memo.from || "おばあちゃん"}が ほんとうに 体験した おはなしです。`,
    ...experience.map((t) => `${t}。`),
    "そのときの きもちは、いまも むねの なかに あります。",
    "めを とじると、あの日の けしきが みえてきます。",
    "あの日の おとも、においも、ちゃんと おぼえています。",
    "おもいだすたびに、こころが ぽかぽかします。",
  ] : [
    `あるところに、${hero}が いました。`,
    `ある あさ、${hero}は おもいました。「きょうは ${adv}ぞ!」`,
    `おひさまが にっこり。かぜが そよそよ。さあ、しゅっぱつです。`,
    `みちの とちゅうで、ちいさな とりさんに あいました。「いっしょに いこう!」`,
    `おおきな きの したで、みんなで ひとやすみ。どんぐりが ころころ。`,
    `かわを わたるのは ちょっと こわい。でも ${hero}は ゆうきを だしました。`,
    `「できた!」 みんなが ぱちぱち てを たたきました。`,
    `すてきな はなばたけに つきました。いい においが します。`,
    `${hero}は おはなを つんで、おみやげに しました。`,
    `そらが オレンジいろに なってきました。そろそろ かえる じかんです。`,
    `おうちの あかりが みえてきました。あたたかい においが します。`,
    `「ただいま!」 だいすきな ひとが ぎゅっと だきしめてくれました。`,
    `きょうの ぼうけんの おはなしを、たくさん たくさん しました。`,
    `よるに なると、おほしさまが きらきら ひかりました。`,
    `${hero}は おふとんの なかで、にっこり わらいました。`,
  ];
  const body = lines.slice(0, storyPageCount - 1);
  while (body.length < storyPageCount - 1) body.push(experience.length ? "たいせつな たいせつな おもいでです。" : `${hero}の ぼうけんは まだまだ つづきます。`);
  body.push(`そして ${memo.from || "おばあちゃん"}は いいました。「${msg}」`);
  return {
    title: experience.length ? `${hero}の おもいで` : `${hero}の だいぼうけん`,
    characterSheet: hero,
    coverScene: "cover",
    pages: body.map((text, i) => ({ text, scene: `scene ${i + 1}` })),
  };
}

/* ---------- おためしのおしゃべり(AIのキーがないとき) ---------- */

const SCRIPT: { key: Exclude<keyof Memo, "kanjiLevel"> | null; ask: (m: Memo) => string; choices?: (m: Memo) => string[] }[] = [
  { key: null, ask: () => CHAT_OPENING },
  { key: "experience", ask: () => "よく 話してくださいましたね。それは いつごろ、どこでの ことですか?" },
  { key: "experience", ask: () => "けしきが 目に うかびます。そのとき、どんな きもちでしたか?" },
  {
    key: "experience",
    ask: () => "たいせつな 思い出ですね。この体験を、だれが 主人公の 絵本に しましょう? ほかの 考えでも いいですよ。",
    choices: () => ["こどものころの わたし", "お孫さん", "どうぶつたち"],
  },
  {
    key: "hero",
    ask: (m) => `${m.hero}が 主人公ですね。体験したことを、どんな おはなしに しましょう?`,
    choices: () => ["あったことを そのまま おはなしに", "むかしの 場所へ あそびにいく", "ふしぎなことが ひとつ おきる"],
  },
  { key: "adventure", ask: () => "いいですね。ほんとうには なかったことを、ひとつ 足しても いいですよ。なにを 足しましょう?" },
  { key: "outline", ask: () => "わくわくしますね。絵本の さいごに、お孫さんへ ひとこと のせましょう。どんな ことばに しますか?" },
  { key: "message", ask: () => "すてきな ことばですね。さいごに、この絵本は どなたに 贈りますか? よびなで 教えてください。" },
  { key: "to", ask: (m) => `${m.to}に 贈るんですね。${m.to}からは、なんと 呼ばれていますか?` },
  { key: "from", ask: () => "とても すてきな おはなしに なりそうです。この内容で 絵本を つくりましょうか?" },
];

export function demoChat(history: ChatMessage[]): ChatTurn {
  const memo: Memo = { experience: "", hero: "", adventure: "", message: "", from: "", to: "", notes: "", outline: "" };
  const answers = history.filter((m) => m.role === "user").map((m) => m.text.trim());
  answers.forEach((a, i) => {
    const key = SCRIPT[i + 1]?.key;
    if (key === "outline") memo.outline = `なか: ${a}`;
    else if (key === "experience") memo.experience = [memo.experience, a.replace(/[。!?]*$/, "")].filter(Boolean).join("。\n");
    else if (key) memo[key] = a.replace(/(です|だよ|かな)?[。!?]*$/, "").replace(/^💡 /, "");
  });

  const step = Math.min(answers.length, SCRIPT.length - 1);
  const ready = answers.length >= SCRIPT.length - 1;
  return {
    reply: ready && answers.length > SCRIPT.length - 1 ? "はい、ほかにも 思い出したら いつでも 話してくださいね。" : SCRIPT[step].ask(memo),
    choices: ready ? [] : SCRIPT[step].choices?.(memo) ?? [],
    memo,
    ready,
  };
}
