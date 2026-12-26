/** src/components/useSpeech.ts の代わり。Claudeの聞きとり(dictation)を使う。使えない端末では supported=false */
import { useCallback, useEffect, useRef, useState } from "react";

/** いま聞いている欄。聞きとりは ページに1つだけなので、ほかの欄に まざらないようにする */
type Listener = { partial(t: string): void; final(t: string): void; idle(): void };
let active: Listener | null = null;

const ready = (async () => {
  const d = (await window.claude?.use("dictation")) ?? null;
  d?.onPartial(({ text }) => active?.partial(text));
  d?.onFinal(({ text }) => active?.final(text));
  d?.onState(({ state }) => {
    if (state !== "idle") return;
    const a = active;
    active = null;
    a?.idle();
  });
  return d;
})().catch(() => null);
let refused = false;

export function useSpeech(onText: (text: string) => void) {
  const [d, setD] = useState<ClaudeDictation | null>(null);
  const [checking, setChecking] = useState(true); // 声が使えるか しらべているあいだ
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const cb = useRef(onText);
  const mine = useRef<Listener | null>(null);
  useEffect(() => { cb.current = onText; }, [onText]);
  useEffect(() => {
    let alive = true;
    void ready.then((x) => { if (!alive) return; if (!refused) setD(x); setChecking(false); });
    return () => {
      alive = false;
      if (mine.current && active === mine.current) {
        active = null;
        void ready.then((x) => x?.stop()).catch(() => {});
      }
    };
  }, []);

  const toggle = useCallback(() => {
    if (!d) return;
    if (listening) { d.stop().catch(() => {}); return; }
    let said = "";
    const me: Listener = {
      partial: (t) => setHeard(said + t),
      final: (t) => { said += t; setHeard(said); },
      idle: () => {
        setListening(false);
        setHeard("");
        if (said.trim()) cb.current(said.trim());
      },
    };
    if (active) return; // ほかの欄で 聞いているあいだは はじめない
    active = me;
    mine.current = me;
    setListening(true);
    d.start().catch((e: { code?: string }) => {
      if (active === me) active = null;
      setListening(false);
      if (e?.code === "not_granted") { refused = true; setD(null); }
    });
  }, [d, listening]);

  return { supported: Boolean(d), listening, toggle, heard, checking };
}
