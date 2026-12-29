---
name: release-notes
description: Writes release notes from a list of merged changes in the house format. Use when the user asks for release notes, a changelog entry, or a summary of what shipped in a version.
argument-hint: '[version]'
---

# Release notes

1. Collect the merged changes the user points to (a file, a git log, or pasted text).
2. Sort them with the bundled script, which reads one change per line and prints them grouped:

   ```bash
   python3 "${CLAUDE_SKILL_DIR}/scripts/group.py" < changes.txt
   ```

3. Write the notes in this format:
   - Title: `## <version> (<date>)`
   - Sections in this order, leaving out empty ones: `### Breaking`, `### Added`, `### Fixed`.
   - One line per change, starting with a verb in the past tense, under 90 characters.
   - Describe what changed for the person using the product. Leave out internal work such as refactors, dependency bumps and CI changes.
   - Every breaking change ends with what the reader must do, starting with "Action:".
4. Do not add an introduction, a closing line or emoji.
