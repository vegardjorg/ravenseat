---
id: V
title: visible change (the design reviewer checks these; do them first)
applies: {"label": ["visual"]}
---
1. Every state: empty, loading, error, and a long or odd value; each says what to do.
2. Keyboard: every control works with Tab, Enter and Space; focus lands somewhere sensible after the focused element goes.
3. Names: real elements (button, label) with an accessible name; no meaning by colour alone.
4. Light and dark mode: colours from the project's tokens only; check the contrast of muted and disabled text.
5. Reuse the existing components and CSS classes before adding one; plain words, never raw codes.
6. The board is used on a PC only: check it 1440 px wide, in light and dark. No phone layout, and take nothing away for one.
7. Deliver the EVIDENCE line (the protocol's QA evidence section); no dev server.
