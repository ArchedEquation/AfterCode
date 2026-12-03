"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

const noop = () => () => undefined;

/** Text for the ear: citation markers and markup removed. */
export function speakable(text: string): string {
  return text.replace(/\s*\[[^\]]*\]/g, "").replace(/[*_`#]/g, "").replace(/\s{2,}/g, " ").trim();
}

/**
 * The ghost's narration, read aloud by the browser's own speech synthesis (no audio service, no
 * recording). One narration at a time; leaving the page stops it.
 */
export function useNarrator() {
  const supported = useSyncExternalStore(noop, () => "speechSynthesis" in window, () => false);
  const [speaking, setSpeaking] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    };
  }, []);

  const stop = useCallback(() => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(null);
  }, []);

  const speak = useCallback((id: string, text: string) => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(speakable(text));
    utterance.rate = 0.94;
    utterance.pitch = 0.92;
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find((v) => /en[-_](GB|US)/i.test(v.lang) && /natural|neural|google/i.test(v.name)) ?? voices.find((v) => v.lang.startsWith("en"));
    if (voice) utterance.voice = voice;
    utterance.onend = () => setSpeaking((current) => (current === id ? null : current));
    utterance.onerror = () => setSpeaking(null);
    setSpeaking(id);
    window.speechSynthesis.speak(utterance);
  }, []);

  return { supported, speaking, speak, stop };
}
