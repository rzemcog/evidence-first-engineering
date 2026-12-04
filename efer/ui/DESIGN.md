# Interface design: Read + Operate

EFER UI is an experimental read-only registry viewer. Preserve project scope, entity identity, exact revision pins and the distinction between latest, approved and normative status in every view.

- **Read:** Put the human-readable title, status and content before technical identifiers. Render text with its original paragraphs, string arrays as lists, uniform scalar records as tables, and other nested data as structured fields or cards. Keep unknown keys verbatim. Expose raw JSON and integrity metadata in a collapsed disclosure.
- **Operate:** Make project selection, search, filters, navigation and revision comparison predictable. Use revision-pinned links and clearly report missing titles, data, approvals and failed reads. Planned sections must remain marked as planned.
- Preserve RU/EN and light/dark/system preferences. Use existing theme tokens, semantic HTML, visible keyboard focus and textual status labels. Keep prose readable on narrow screens and allow wide tables to scroll inside their own region.
- Cache project-scoped reads for the current workspace session. Clear and cancel them when the project changes. Refresh the page to reload a snapshot. All registry operations in this interface are read-only.
