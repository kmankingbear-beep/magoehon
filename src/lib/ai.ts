import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import sharp from "sharp";
import { CHAT_SYSTEM, ChatSchema, PageSchema, SYSTEM, StorySchema, chatMessages, revisePrompt, storyPrompt } from "./prompts";
import type { ReviseArgs } from "./prompts";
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

export async function generateStory(memo: Memo, storyPageCount: number): Promise<StoryResult> {
  const story = await parse(
    StorySchema,
    storyPrompt(memo, storyPageCount),
  );
  return { ...story, pages: story.pages.slice(0, storyPageCount) };
}

export async function revisePage(args: ReviseArgs) {
  return parse(
    PageSchema,
    revisePrompt(args),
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

export async function chatTurn(history: ChatMessage[]): Promise<ChatTurn> {
  const messages = chatMessages(history);
  try {
    return await structured(ChatSchema, CHAT_SYSTEM, messages, { effort: "low", maxTokens: process.env.ANTHROPIC_API_KEY ? 4000 : 1800 });
  } catch (e) {
    if (e instanceof Error && e.message.includes("無料分")) throw e;
    throw new Error("うまく聞き取れませんでした。もう一度お話しください。");
  }
}
