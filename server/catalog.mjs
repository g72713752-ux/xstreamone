// Shared subtitle helper (SRT → WebVTT conversion).

export function srtToVtt(input) {
  let text = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(text.trimStart())) return text.trimStart();
  const pad = (frac) => frac.padEnd(3, '0');
  // Full timestamps: HH:MM:SS,mmm — auto-generated SRT files
  // sometimes use one or two fractional digits, so accept 1–3 and pad.
  text = text.replace(
    /(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/g,
    (_, ts, frac) => `${ts}.${pad(frac)}`,
  );
  // Some SRT files omit hours: MM:SS,mmm --> MM:SS,mmm
  text = text.replace(
    /(^|\n)(\d{1,2}:\d{2})[,.](\d{1,3})(?=\s*-->)/g,
    (_, pre, ts, frac) => `${pre}00:${ts}.${pad(frac)}`,
  );
  text = text.replace(
    /(-->\s*)(\d{1,2}:\d{2})[,.](\d{1,3})/g,
    (_, arrow, ts, frac) => `${arrow}00:${ts}.${pad(frac)}`,
  );
  return `WEBVTT\n\n${text.trim()}\n`;
}
