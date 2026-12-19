// Renders the small amount of Markdown the agent uses in short text: `code` and **bold**.
// Everything else stays plain text, so nothing from the model becomes HTML.
const TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;

export default function InlineText({ text }) {
  const parts = String(text ?? "").split(TOKEN);
  return parts.map((part, i) => {
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      return <code key={i} className="inline-code notranslate" translate="no">{part.slice(1, -1)}</code>;
    }
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}
