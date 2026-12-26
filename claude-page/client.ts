/**
 * src/lib/client.ts の代わり。サーバーを通さず、このページを開いている人の Claude に直接お願いする。
 * 絵の生成はしない。
 */
import { z } from "zod";
import { CHAT_SYSTEM, ChatSchema, SYSTEM, chatMessages, revisePrompt, storyPrompt, type ReviseArgs } from "../src/lib/prompts";
import type { ChatMessage, ChatTurn, Memo, ServerStatus, StoryResult } from "../src/lib/types";

type Turn = { role: "user" | "assistant"; content: string };

const TextOnlyStory = z.object({
  title: z.string().describe("絵本のタイトル(ひらがな中心、20文字以内)"),
  pages: z.array(z.object({ text: z.string().describe("そのページの文章(日本語)") })),
});
const TextOnlyPage = z.object({ text: z.string().describe("なおしたあとの、このページの文章") });

const NO_PICTURES = `# 今回のちがい
今回は挿絵をつくりません。scene, characterSheet, coverScene, artDirection は書かず、文章だけを書いてください。
絵がなくても様子が目に浮かぶように、見えるもの、音、においを言葉に入れてください。`;

function format(schema: z.ZodType) {
  const js = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete js.$schema;
  return `# 返事の形\n次の JSON Schema に合う JSON オブジェクトだけを書いてください。前後に説明やコードブロックは書かないでください。\n${JSON.stringify(js)}`;
}

function messageFor(code: string | undefined) {
  switch (code) {
    case "not_granted": return "Claudeを使う許可が ありませんでした。ページを開きなおして「許可」を えらんでください。";
    case "rate_limited": return "Claudeが こみあっているか、使える回数の上限です。すこし待ってから おためしください。";
    case "session_expired": return "Claudeに もう一度 ログインしてください。";
    case "refused": return "この内容では つくれませんでした。言葉をかえて おためしください。";
    case "sampling_disabled": case "not_declared": case "capability_disabled": case "capability_removed":
      return "このアカウントでは、このページから Claudeを使えません。";
    default: return "Claudeの返事が ありませんでした。もう一度 おためしください。";
  }
}

async function askClaude(input: Turn[]): Promise<string> {
  const sample = await window.claude?.use("sample");
  if (!sample) throw new Error("Claudeに つながりませんでした。Claudeの画面の中で、ログインして 開いてください。");
  try {
    return (await sample(input, { cache: false, modelTier: "default" })).text;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    console.error("sample failed", code, (e as { message?: string })?.message);
    throw new Error(messageFor(code));
  }
}

function read<T extends z.ZodType>(schema: T, text: string): z.infer<T> | null {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const r = schema.safeParse(JSON.parse(text.slice(a, b + 1)));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

async function structured<T extends z.ZodType>(schema: T, input: Turn[]): Promise<z.infer<T>> {
  const r = read(schema, await askClaude(input));
  if (!r) throw new Error("返事を うまく読みとれませんでした。もう一度 おためしください。");
  return r;
}

async function chat(history: ChatMessage[]): Promise<ChatTurn> {
  const [start, ...rest] = chatMessages(history);
  const input: Turn[] = [
    { role: "user", content: `${CHAT_SYSTEM}\n\n${format(ChatSchema)}\n\n${start.content}` },
    ...rest,
  ];
  // これまでの返事は言葉だけを渡しているので、最後に返事の形を もう一度伝える
  const last = input.length - 1;
  input[last] = { role: "user", content: `${input[last].content}\n\n(返事は、決めた形の JSON だけで。reply, choices, memo, ready をすべて入れる)` };
  return structured(ChatSchema, input);
}

async function story(memo: Memo, count: number): Promise<StoryResult> {
  const r = await structured(TextOnlyStory, [
    { role: "user", content: `${SYSTEM}\n\n${NO_PICTURES}\n\n${storyPrompt(memo, count)}\n\n${format(TextOnlyStory)}` },
  ]);
  if (r.pages.length < count) throw new Error("ページが たりませんでした。もう一度 おためしください。");
  return { title: r.title, characterSheet: "", coverScene: "", pages: r.pages.slice(0, count).map((p) => ({ text: p.text, scene: "" })) };
}

async function revise(args: ReviseArgs) {
  const r = await structured(TextOnlyPage, [
    { role: "user", content: `${SYSTEM}\n\n${NO_PICTURES}\n\n${revisePrompt(args)}\n\n${format(TextOnlyPage)}` },
  ]);
  return { text: r.text, scene: "", redrawImage: false };
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  switch (url) {
    case "/api/chat": return (await chat((body as { history: ChatMessage[] }).history)) as T;
    case "/api/story": {
      const { memo, storyPageCount } = body as { memo: Memo; storyPageCount: number };
      return (await story(memo, storyPageCount)) as T;
    }
    case "/api/revise": return (await revise(body as ReviseArgs)) as T;
  }
  throw new Error(`unknown: ${url}`);
}

export async function getStatus(): Promise<ServerStatus> {
  return { textAI: true, imageAI: true };
}

function noImages(): never {
  throw new Error("このページでは 絵の生成は しません。");
}
export const illustrate = noImages;
export const illustrateCharacters = noImages;

export function newId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
