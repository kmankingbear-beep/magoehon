/** Claudeの中のページで使える機能(使う分だけ) */
type ClaudeDictation = {
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  onPartial(cb: (e: { text: string }) => void): unknown;
  onFinal(cb: (e: { text: string }) => void): unknown;
  onState(cb: (e: { state: string; reason?: string }) => void): unknown;
};
type ClaudeCaps = {
  sample: (
    input: string | { role: "user" | "assistant"; content: string }[],
    opts?: { cache?: boolean; modelTier?: "default" | "complex" | "quick" },
  ) => Promise<{ text: string; truncated: boolean }>;
  tts: { speak(text: string, opts?: { rate?: number }): Promise<unknown>; stop(): unknown };
  dictation: ClaudeDictation;
  downloads: { save(r: { filename: string; data: Blob }): Promise<unknown> };
};
interface Window {
  claude?: { use<K extends keyof ClaudeCaps>(name: K): Promise<ClaudeCaps[K] | null> };
}
