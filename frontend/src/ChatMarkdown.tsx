import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './ChatMarkdown.css'

// Answers are rendered as GitHub-flavoured Markdown, whatever model wrote them. Raw HTML in
// an answer is dropped (skipHtml) and unsafe link schemes are removed, so a model cannot
// inject markup into the page. Links open in a new tab.
//
// Images are never loaded (C01): an <img> would make the browser fetch any URL the model
// wrote, with no click, so text injected into a task could send chat content to an outside
// server. An image is shown as a plain link the user can choose to open. A link whose unsafe
// scheme was removed (empty href) is shown as text, not as a link that looks clickable.
export function ChatMarkdown({ text }: { text: string }) {
  return (
    <div className="chat-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ node: _node, href, children, ...props }) =>
            href ? <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
          img: ({ src, alt }) => {
            const label = alt ? `Image: ${alt}` : 'Image'
            return typeof src === 'string' && src
              ? <a className="chat-markdown-image" href={src} target="_blank" rel="noopener noreferrer nofollow">{label} (not loaded)</a>
              : <span className="chat-markdown-image">{label}</span>
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
