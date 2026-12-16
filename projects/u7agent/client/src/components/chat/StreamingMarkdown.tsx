import { useStreamingMarkdownText } from "../../hooks/useStreamingMarkdownText";
import { MarkdownView } from "../markdown/MarkdownView";

export function StreamingMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  const displayText = useStreamingMarkdownText(text, streaming);
  return <MarkdownView text={displayText} />;
}
