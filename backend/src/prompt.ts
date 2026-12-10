/**
 * Everything interpolated into an LLM prompt that came from a user or a document goes through
 * here, so untrusted text can never close a tag (`</passage>`) or break out of an attribute (`"`).
 */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
