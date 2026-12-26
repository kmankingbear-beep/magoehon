"use client";
import { useEffect, useRef, useState } from "react";
import { postJson } from "@/lib/client";
import { CHAT_OPENING, canMakeStory, type ChatMessage, type ChatTurn, type Memo } from "@/lib/types";
import { platform } from "@/lib/platform";
import { useSpeech } from "./useSpeech";
import { useVoice } from "./useVoice";

const EMPTY: Memo = { experience: "", hero: "", adventure: "", message: "", from: "", to: "", notes: "", outline: "", age: "" };

const FIELDS: { key: Exclude<keyof Memo, "kanjiLevel">; label: string }[] = [
  { key: "experience", label: "体験したこと" },
  { key: "hero", label: "主人公" },
  { key: "adventure", label: "どんなおはなし" },
  { key: "outline", label: "おはなしのながれ" },
  { key: "notes", label: "ほかに 入れたいこと" },
  { key: "message", label: "さいごの ひとこと" },
  { key: "to", label: "だれへ" },
  { key: "age", label: "なんさい・なん年生" },
  { key: "from", label: "だれから" },
];

/** 「はじめ: なか: おわり:」のように見出しだけのものは、まだ決まっていないあつかい */
function hasContent(v: unknown) {
  return typeof v === "string" && v.replace(/(はじめ|なか|おわり)\s*[::]/g, "").trim() !== "";
}

/** AIとおしゃべりしながら、絵本のもとになる話を聞き出す */
export default function ChatStep({ initial, onDone, onTypeInstead }: {
  initial?: Memo; onDone: (memo: Memo) => void; onTypeInstead: (memo: Memo) => void;
}) {
  const [draft] = useState(() => platform.draft?.load() ?? null);
  const [messages, setMessages] = useState<ChatMessage[]>(draft?.messages ?? [{ role: "assistant", text: CHAT_OPENING }]);
  const [memo, setMemo] = useState<Memo>(draft?.memo ?? initial ?? EMPTY);
  const [ready, setReady] = useState(draft?.ready ?? false);
  const [choices, setChoices] = useState<string[]>(draft?.choices ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const voice = useVoice();
  const log = useRef<HTMLDivElement>(null);

  async function ask(history: ChatMessage[]) {
    setBusy(true);
    setError("");
    try {
      const r = await postJson<ChatTurn>("/api/chat", { history });
      setMessages([...history, { role: "assistant", text: r.reply }]);
      setMemo((m) => ({ ...m, ...Object.fromEntries(Object.entries(r.memo).filter(([, v]) => hasContent(v))) }));
      setReady(r.ready);
      setChoices((r.choices ?? []).filter(Boolean).slice(0, 4));
      voice.speak(r.reply);
    } catch (e) {
      setError(e instanceof Error ? e.message : "うまくいきませんでした");
      setMessages(history);
    } finally {
      setBusy(false);
    }
  }

  function answer(t: string) {
    const v = t.trim();
    if (!v || busy) return;
    voice.stop();
    setText("");
    setChoices([]);
    void ask([...messages, { role: "user", text: v }]);
  }

  const mic = useSpeech(answer);

  // 声だけで進めるときも、声が使えない端末では 文字の欄を出して 止まらないようにする
  const showTyping = !platform.voiceOnly || (!mic.supported && !mic.checking);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (draft) return; // とちゅうからの つづき
    // はじめの質問は、体験したことについて。AIを待たずにすぐ出す
    voice.speak(CHAT_OPENING);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    // 自分の返事が1つでもあれば、とちゅうを おぼえておく
    if (messages.some((m) => m.role === "user")) platform.draft?.save({ messages, memo, ready, choices });
  }, [messages, memo, ready, choices]);

  function undo() {
    // さいごの自分の返事と、それへのAIの返事を取り消す
    const i = messages.map((m) => m.role).lastIndexOf("user");
    if (i < 0) return;
    voice.stop();
    setMessages(messages.slice(0, i));
    setReady(false);
    setChoices([]);
  }

  const last = [...messages].reverse().find((m) => m.role === "assistant");

  return (
    <section className="card wide chat">
      <div className="pagehead">
        <h1>AIと おしゃべり</h1>
        {voice.supported && (
          <button className={`btn small ${voice.enabled ? "pressed" : ""}`} onClick={() => { voice.stop(); voice.setEnabled(!voice.enabled); }}>
            {voice.enabled ? "🔊 声で読む: オン" : "🔇 声で読む: オフ"}
          </button>
        )}
      </div>

      <div className="chat-grid">
        <div className="chat-main">
          <div className="chat-log" ref={log}>
            {messages.map((m, i) => (
              <div key={i} className={`bubble-row ${m.role}`}>
                {m.role === "assistant" && <span className="avatar" aria-hidden>🧸</span>}
                <p className="bubble">{m.text}</p>
              </div>
            ))}
            {busy && (
              <div className="bubble-row assistant">
                <span className="avatar" aria-hidden>🧸</span>
                <p className="bubble typing"><span>●</span><span>●</span><span>●</span></p>
              </div>
            )}
          </div>

          {error && (
            <p className="error">
              {error}{" "}
              {messages.at(-1)?.role === "user" && <button className="btn small" disabled={busy} onClick={() => void ask(messages)}>もう一度 ためす</button>}
            </p>
          )}

          {choices.length > 0 && !busy && (
            <div className="chat-choices">
              <span className="hint">えらんでも、じぶんで考えても いいですよ</span>
              <div className="choices">
                {choices.map((c) => <button key={c} className="choice idea" onClick={() => answer(c)}>💡 {c}</button>)}
              </div>
            </div>
          )}

          <div className="chat-input">
            {mic.supported && (
              <button className={`btn mic-huge ${mic.listening ? "on" : ""}`} disabled={busy} onClick={() => { voice.stop(); mic.toggle(); }}>
                {mic.listening ? "■ 聞いています… (おわったら おす)" : "🎤 おはなしする"}
              </button>
            )}
            {mic.listening && mic.heard && <p className="heard">{mic.heard}</p>}
            {platform.voiceOnly && showTyping && <p className="hint">この端末では 声が使えないので、文字で こたえてください。パソコンの Chrome か Claudeのアプリなら、声で おはなしできます。</p>}
            {showTyping && <form className="row" onSubmit={(e) => { e.preventDefault(); answer(text); }}>
              <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="文字で こたえることも できます" />
              <button className="btn big" disabled={!text.trim() || busy}>おくる</button>
            </form>}
            <div className="row wrap">
              {last && voice.supported && <button className="btn small" onClick={() => voice.speak(last.text)}>🔁 もう一度 きく</button>}
              <button className="btn small" disabled={busy || !messages.some((m) => m.role === "user")} onClick={undo}>↩ ひとつ前に もどる</button>
            </div>
          </div>
        </div>

        <aside className="chat-memo">
          <span className="label">わかったこと</span>
          <dl>
            {FIELDS.map((f) => (
              <div key={f.key} className={hasContent(memo[f.key]) ? "got" : ""}>
                <dt>{hasContent(memo[f.key]) ? "✓" : "・"} {f.label}</dt>
                <dd>{memo[f.key] || "まだ"}</dd>
              </div>
            ))}
          </dl>
          {!platform.voiceOnly && <button className="btn small ghost" onClick={() => onTypeInstead(memo)}>文字で 入力する</button>}
        </aside>
      </div>

      <button className={`btn primary huge ${ready ? "glow" : ""}`} disabled={!canMakeStory(memo) || busy} onClick={() => { voice.stop(); onDone(memo); }}>
        このおはなしで 絵本をつくる
      </button>
    </section>
  );
}
