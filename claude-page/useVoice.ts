/** src/components/useVoice.ts の代わり。Claudeの声(tts)で読み上げる */
import { useCallback, useEffect, useState } from "react";

const ready = (async () => (await window.claude?.use("tts")) ?? null)().catch(() => null);

export function useVoice() {
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    let alive = true;
    void ready.then((t) => { if (alive) setSupported(Boolean(t)); });
    return () => { alive = false; void ready.then((t) => t?.stop()); };
  }, []);
  const speak = useCallback((text: string) => {
    if (!enabled) return;
    void ready.then(async (t) => {
      if (!t) return;
      setSpeaking(true);
      try {
        await t.speak(text.replace(/ /g, ""), { rate: 0.85 });
      } catch (e) {
        if ((e as { code?: string })?.code === "not_granted") setSupported(false);
      } finally {
        setSpeaking(false);
      }
    });
  }, [enabled]);
  const stop = useCallback(() => { void ready.then((t) => t?.stop()); setSpeaking(false); }, []);
  return { supported, enabled, setEnabled, speaking, speak, stop };
}
