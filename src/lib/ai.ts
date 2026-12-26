import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import sharp from "sharp";
import type { ChatMessage, ChatTurn, Memo, StoryResult } from "./types";

export const MODEL = "claude-opus-5-5";

export function hasTextAI() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY || hasCloudflare());
}
/** 文章のAIを何で動かしているか(画面の表示用) */
export function textEngine() {
  if (process.env.ANTHROPIC_API_KEY) return "claude";
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (hasCloudflare()) return "cloudflare";
  return "demo";
}
export function hasImageAI() {
  return Boolean(hasCloudflare() || process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
}
function hasCloudflare() {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
}

let client: Anthropic | null = null;
function getClient() {
  client ??= new Anthropic();
  return client;
}

const SYSTEM = `あなたは、おじいちゃん・おばあちゃんがお孫さんに贈る絵本を一緒につくる、やさしい絵本作家です。
- 対象は3〜8歳くらいの子ども。ひらがな中心で、むずかしい漢字は使わない。
- 1ページの文章は2〜3文、全角60文字以内。声に出して読みやすいリズムにする。
- 怖い・悲しい展開は避け、あたたかく前向きなおはなしにする。
- 最後のページで、贈る人が伝えたい言葉が自然に伝わるようにする。
- 挿絵の指示(scene, characterSheet, coverScene)は画像生成AI向けに英語で書く。文字や吹き出しを絵に入れない指示にする。
- characterSheet には主人公など登場人物の見た目(年齢、髪型、服の色など)を具体的に書き、全ページで同じ見た目になるようにする。
- artDirection には、この1冊の絵の方針(色づかい、光、季節、構図のくせ、線のタッチ)を英語で3〜5文で書く。全ページ共通で使う。
- scene には、そのページで描くもの(だれが・どこで・何をしている・表情・カメラの距離)を具体的に書く。`;

const StorySchema = z.object({
  title: z.string().describe("絵本のタイトル(ひらがな中心、20文字以内)"),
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

const PageSchema = z.object({
  text: z.string(),
  scene: z.string(),
  redrawImage: z.boolean().describe("挿絵を描き直す必要があるか"),
});

type Msg = { role: "user" | "assistant"; content: string };

/**
 * 決まった形(schema)の返事をAIからもらう。
 * Claude の鍵があれば Claude。なければ Gemini(無料枠)、Gemini がだめなら Cloudflare Workers AI(無料分あり)。
 */
async function structured<T extends z.ZodType>(
  schema: T, system: string, messages: Msg[], opts: { effort: "low" | "medium"; maxTokens: number },
): Promise<z.infer<T>> {
  if (!process.env.ANTHROPIC_API_KEY) {
    if (process.env.GEMINI_API_KEY) {
      try {
        const r = await geminiJson(schema, system, messages, opts.effort);
        lastText.geminiError = "";
        return r;
      } catch (e) {
        console.error("gemini text failed", e);
        lastText.geminiError = String(e instanceof Error ? e.message : e).slice(0, 300);
        if (!hasCloudflare()) throw e instanceof GeminiUserError ? e : new Error("AIの返事がありませんでした。もう一度お試しください。");
      }
    }
    lastText.engine = "cloudflare";
    return cloudflareJson(schema, system, messages, opts.maxTokens);
  }
  lastText.engine = "claude";
  const res = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: opts.maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: opts.effort, format: zodOutputFormat(schema) },
    system,
    messages,
  });
  if (res.stop_reason === "refusal") throw new Error("AIがこの内容では作れませんでした。言葉を変えてもう一度お試しください。");
  if (!res.parsed_output) throw new Error("AIの返事を読み取れませんでした。もう一度お試しください。");
  return res.parsed_output as z.infer<T>;
}

/** 返事の文章から JSON の部分だけを取り出す */
function extractJson(text: string): unknown {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : t;
  const a = body.indexOf("{"), b = body.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no json");
  return JSON.parse(body.slice(a, b + 1));
}

class GeminiUserError extends Error {}

/** さいごに返事をしたAI(動作確認用) */
export const lastText = { engine: "", geminiError: "", geminiTries: [] as string[] };

/** Gemini に渡す JSON Schema("$schema" の行は外す) */
function jsonSchemaFor(schema: z.ZodType) {
  const js = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete js.$schema;
  return js;
}

/** Gemini の無料枠で使う文章モデル。公開アプリで動くと確かめた 3.6 を先頭に。上から順にためし、見つからなければ次へ */
const GEMINI_TEXT_MODELS = ["gemini-3.6-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3-flash-preview"];
let geminiWorkingModel: string | null = null;

async function geminiJson<T extends z.ZodType>(schema: T, system: string, messages: Msg[], effort: "low" | "medium"): Promise<z.infer<T>> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const models = process.env.GEMINI_TEXT_MODEL
    ? [process.env.GEMINI_TEXT_MODEL]
    : geminiWorkingModel ? [geminiWorkingModel, ...GEMINI_TEXT_MODELS.filter((m) => m !== geminiWorkingModel)] : GEMINI_TEXT_MODELS;
  const contents = messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  let lastErr: unknown = null;
  let limited = false;
  lastText.geminiTries = [];
  for (const model of models) {
    let useThinking = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const startedAt = Date.now();
      const note = (what: string) => lastText.geminiTries.push(`${model} ${what} ${Math.round((Date.now() - startedAt) / 1000)}s`);
      try {
        const res = await ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: system,
            responseMimeType: "application/json",
            responseJsonSchema: jsonSchemaFor(schema),
            temperature: 0.8,
            // 考える時間を短くして、返事を早くする
            ...(useThinking ? { thinkingConfig: { thinkingLevel: effort === "low" ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW } } : {}),
            abortSignal: AbortSignal.timeout(effort === "low" ? 25_000 : 45_000),
          },
        });
        const parsed = schema.safeParse(extractJson(res.text ?? ""));
        if (parsed.success) {
          note("ok");
          geminiWorkingModel = model;
          lastText.engine = `gemini:${model}`;
          return parsed.data;
        }
        note("bad json");
        lastErr = new Error(`gemini bad json: ${parsed.error.message.slice(0, 200)}`);
      } catch (e) {
        lastErr = e;
        const msg = String(e instanceof Error ? e.message : e);
        note(msg.match(/\b[45]\d\d\b/)?.[0] ?? (e instanceof Error ? e.name : "error"));
        // モデルが見つからない → 次のモデルへ
        if (/\b404\b|not found|NOT_FOUND|not supported/i.test(msg)) break;
        // こみあっている・返事がおそい → 待たずに次のモデルへ
        if (/\b50[0-4]\b|UNAVAILABLE|overloaded|abort|timeout/i.test(msg) || (e instanceof Error && /Abort|Timeout/.test(e.name))) break;
        // 回数の上限(モデルごとに別)→ 次のモデルへ
        if (/\b429\b|RESOURCE_EXHAUSTED/i.test(msg)) { limited = true; break; }
        if (/API key|API_KEY|PERMISSION_DENIED|\b401\b|\b403\b/i.test(msg)) throw e;
        // 考える時間の設定に対応していないモデル → 設定なしでもう一度
        if (/\b400\b|INVALID_ARGUMENT/i.test(msg)) useThinking = false;
      }
      console.error("gemini text retry", model, attempt, String(lastErr).slice(0, 300));
    }
  }
  if (limited) throw new GeminiUserError("きょうの無料分を使いきったか、こみあっています。しばらくしてからおためしください。");
  throw lastErr instanceof Error ? lastErr : new Error("gemini failed");
}

async function cloudflareJson<T extends z.ZodType>(schema: T, system: string, messages: Msg[], maxTokens: number): Promise<z.infer<T>> {
  const model = process.env.CLOUDFLARE_TEXT_MODEL || "@cf/google/gemma-4-26b-a4b-it";
  const format = `\n\n# 返事の形\n返事は、次の JSON Schema に合う JSON オブジェクトだけを書いてください。前後に説明やコードブロックは書かないでください。文章はすべて自然な日本語で書いてください(英語と指定された項目は英語)。\n${JSON.stringify(z.toJSONSchema(schema))}`;
  const body = {
    messages: [{ role: "system", content: system + format }, ...messages],
    max_tokens: maxTokens,
    temperature: 0.7,
  };
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(110_000),
    }).catch((e) => {
      console.error("cloudflare text timeout/network", e);
      throw new Error("AIの返事がおそすぎました。もう一度お試しください。");
    });
    const json = (await res.json().catch(() => ({}))) as {
      result?: { response?: unknown; choices?: { message?: { content?: string } }[] };
      errors?: { message?: string }[];
    };
    if (!res.ok) {
      console.error("cloudflare text error", res.status, JSON.stringify(json).slice(0, 500));
      if (res.status === 429 || /neuron|limit/i.test(JSON.stringify(json))) {
        throw new Error("きょうの無料分を使いきりました。あしたまた、おためしください。");
      }
      throw new Error("AIの返事がありませんでした。もう一度お試しください。");
    }
    const r = json.result ?? {};
    const raw = typeof r.response === "object" && r.response !== null
      ? JSON.stringify(r.response)
      : String(r.response ?? r.choices?.[0]?.message?.content ?? "");
    try {
      const parsed = schema.safeParse(extractJson(raw));
      if (parsed.success) return parsed.data;
      lastErr = parsed.error.message.slice(0, 300);
    } catch (e) {
      lastErr = `${e instanceof Error ? e.message : e}: ${raw.slice(0, 200)}`;
    }
    console.error("cloudflare text: bad json", attempt, lastErr);
  }
  throw new Error("AIの返事を読み取れませんでした。もう一度お試しください。");
}

async function parse<T extends z.ZodType>(schema: T, user: string): Promise<z.infer<T>> {
  return structured(schema, SYSTEM, [{ role: "user", content: user }], { effort: "medium", maxTokens: process.env.ANTHROPIC_API_KEY ? 16000 : 4000 });
}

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

export async function generateStory(memo: Memo, storyPageCount: number): Promise<StoryResult> {
  const story = await parse(
    StorySchema,
    `次のメモから、物語ページがちょうど${storyPageCount}ページの絵本をつくってください。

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
${memo.outline ? `\nおしゃべりで決めた、おはなしのながれ(このながれに沿って、ページに分けてください):\n${memo.outline}` : ""}
${memo.notes ? `\nそのほかに入れたいこと(できるだけ物語に生かしてください):\n${memo.notes}` : ""}`,
  );
  return { ...story, pages: story.pages.slice(0, storyPageCount) };
}

export async function revisePage(args: {
  title: string;
  characterSheet: string;
  pages: { text: string }[];
  index: number;
  current: { text: string; scene: string };
  request: string;
}) {
  const all = args.pages.map((p, i) => `${i + 1}ページ: ${p.text}`).join("\n");
  return parse(
    PageSchema,
    `絵本「${args.title}」の${args.index + 1}ページ目を、ご希望に合わせて直してください。
ほかのページとのつながりは保ってください。絵だけの希望なら文章は変えず、文章だけの希望なら redrawImage を false にしてください。

登場人物の見た目: ${args.characterSheet}

全体の文章:
${all}

いまの${args.index + 1}ページ目:
文章: ${args.current.text}
挿絵: ${args.current.scene}

ご希望: ${args.request}`,
  );
}

/** 挿絵を作る。Gemini があれば Gemini、なければ OpenAI。references は見本の絵(data URL) */
export async function generateIllustration(prompt: string, references: string[] = []): Promise<{ image: string; engine: string }> {
  // 無料の Cloudflare を優先。なければ Gemini、なければ OpenAI
  if (hasCloudflare()) {
    try {
      // FLUX.2 klein: 見本の絵(設定画)を見ながらかけるので、ページごとの見た目がそろいやすい
      return { image: await toJpeg(await fluxKlein(prompt, references), 2048), engine: "flux-2-klein" };
    } catch (e) {
      console.error("flux-2-klein failed, falling back to schnell", e);
      return { image: await toJpeg(await cloudflareImage(prompt), 2048), engine: `flux-1-schnell (klein: ${String(e).slice(0, 200)})` };
    }
  }
  const raw = process.env.GEMINI_API_KEY ? await geminiImage(prompt, references) : await openaiImage(prompt);
  return { image: await toJpeg(raw), engine: process.env.GEMINI_API_KEY ? "gemini" : "openai" };
}

/** Cloudflare Workers AI の FLUX.2 klein(見本の絵を最大4枚まで渡せる) */
async function fluxKlein(prompt: string, references: string[]): Promise<Buffer> {
  const model = process.env.CLOUDFLARE_REF_IMAGE_MODEL || "@cf/black-forest-labs/flux-2-klein-4b";
  const form = new FormData();
  form.append("prompt", prompt.slice(0, 2048));
  form.append("width", "1024");
  form.append("height", "672");
  const refs = references.map((r) => r.match(/^data:(.+?);base64,(.+)$/)).filter((m) => m !== null).slice(0, 4);
  for (const [i, m] of refs.entries()) {
    const small = await sharp(Buffer.from(m[2], "base64")).resize({ width: 768, height: 768, fit: "inside" }).jpeg({ quality: 88 }).toBuffer();
    form.append(`input_image_${i}`, new Blob([new Uint8Array(small)], { type: "image/jpeg" }), `ref${i}.jpg`);
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
    body: form,
    signal: AbortSignal.timeout(90_000),
  });
  const json = (await res.json().catch(() => ({}))) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] };
  const image = json.result?.image ?? json.image;
  if (!res.ok || !image) {
    throw new Error(`klein ${res.status}: ${json.errors?.[0]?.message ?? JSON.stringify(json).slice(0, 200)}`);
  }
  return Buffer.from(image, "base64");
}

/** Cloudflare Workers AI(FLUX.1 schnell)。毎日の無料分がある。正方形で返るので、上下が少し切れる */
async function cloudflareImage(prompt: string): Promise<Buffer> {
  const model = process.env.CLOUDFLARE_IMAGE_MODEL || "@cf/black-forest-labs/flux-1-schnell";
  const text = `${prompt}\nKeep all important subjects in the middle band of the image; the top and bottom edges will be cropped.`;
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
    body: JSON.stringify({ prompt: text.slice(0, 2048), steps: 8 }),
  });
  const json = (await res.json().catch(() => ({}))) as { result?: { image?: string }; image?: string; errors?: { message?: string }[] };
  const image = json.result?.image ?? json.image;
  if (!res.ok || !image) {
    console.error("cloudflare image error", res.status, JSON.stringify(json).slice(0, 500));
    throw new Error(`Cloudflare ${res.status}: ${json.errors?.[0]?.message ?? "no image"}`);
  }
  return Buffer.from(image, "base64");
}

async function geminiImage(prompt: string, references: string[]): Promise<Buffer> {
  // Gemini の Interactions API(画像生成の公式ドキュメントの書き方)
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: "v1beta" } });
  const images = references.map((r) => r.match(/^data:(.+?);base64,(.+)$/)).filter((m) => m !== null);
  const interaction = await ai.interactions.create({
    model: process.env.GEMINI_IMAGE_MODEL || "gemini-nano-banana-2.1",
    input: [
      { type: "text", text: prompt },
      ...images.map((m) => ({ type: "image" as const, mime_type: m[1], data: m[2] })),
    ],
    response_format: {
      type: "image",
      aspect_ratio: "3:2",
      image_size: process.env.GEMINI_IMAGE_SIZE || "2K",
    },
  } as Parameters<typeof ai.interactions.create>[0]);
  const data = (interaction as { output_image?: { data?: string } }).output_image?.data;
  if (!data) {
    console.error("gemini image: no image", JSON.stringify(interaction).slice(0, 500));
    throw new Error("挿絵を作れませんでした。もう一度お試しください。");
  }
  return Buffer.from(data, "base64");
}

async function openaiImage(prompt: string): Promise<Buffer> {
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-1",
      prompt,
      size: "1536x1024",
      quality: "high",
      n: 1,
    }),
  });
  if (!res.ok) {
    console.error("image API error", res.status, await res.text());
    throw new Error("挿絵を作れませんでした。もう一度お試しください。");
  }
  const json = (await res.json()) as { data: { b64_json: string }[] };
  return Buffer.from(json.data[0].b64_json, "base64");
}

/** 返す大きさをおさえるため JPEG にする(Vercel の応答は4.5MBまで) */
async function toJpeg(buf: Buffer, upscaleTo?: number): Promise<string> {
  let img = sharp(buf);
  if (upscaleTo) img = img.resize({ width: upscaleTo, kernel: "lanczos3" });
  const out = await img.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  return `data:image/jpeg;base64,${out.toString("base64")}`;
}

/* ---------- AIとおしゃべり ---------- */

const CHAT_SYSTEM = `あなたは、おじいちゃん・おばあちゃんがお孫さんに贈る絵本を、いっしょに考える、聞き上手な「おはなし係」です。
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
6. 最後に、だれに贈るか(呼び名)・お孫さんから何と呼ばれているかを1回でまとめて聞き(会話の中ですでにわかっていれば聞かない)、「この内容で絵本をつくりましょうか?」と聞く。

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
experience, hero, adventure, message がそろい、ながれの「おわり」まで決まったら、ready を true にする。
相手がもっと話したそうなら、ready のあとも会話を続けてよい。`;

const ChatSchema = z.object({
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
  }),
  ready: z.boolean(),
});

export async function chatTurn(history: ChatMessage[]): Promise<ChatTurn> {
  // 長い会話は後ろだけ使う。開始の合図のあとが assistant になるようにそろえる
  while (history.length && history[0].role === "user") history = history.slice(1);
  const messages = [
    { role: "user" as const, content: "(おしゃべりを始めてください)" },
    ...history.map((m) => ({ role: m.role, content: m.text })),
  ];
  // Messages API は user と assistant が交互になる必要がある。最初の assistant の前に開始の合図を置いている。
  try {
    return await structured(ChatSchema, CHAT_SYSTEM, messages, { effort: "low", maxTokens: process.env.ANTHROPIC_API_KEY ? 4000 : 1800 });
  } catch (e) {
    if (e instanceof Error && e.message.includes("無料分")) throw e;
    throw new Error("うまく聞き取れませんでした。もう一度お話しください。");
  }
}
