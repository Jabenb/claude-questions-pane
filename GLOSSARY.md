# Glossary

**Question** (Вопрос): one thing Claude needs the person to decide, shown as a card with its own answer field.

**Finding** (Находка): a problem found in review, shown as a question card on the Findings tab and explained on a live example. It is answered like any question.
_Avoid_: issue, bug (when the card is meant).

**Review** (Ревью): the batch of findings one report brings.

**Variant** (Вариант): one possible solution, described without code: title, flow in plain words, pros, cons, size, places it touches. Picking it is an answer; it writes no code.
_Avoid_: fix, solution (when code is meant).

**Fix** (Правка): Claude's change to the code for a finding, made in the files when the person says to fix; Claude reports it without a diff.
_Avoid_: patch, proposal, diff.

**Not a problem** (Не проблема): the person's answer that closes a finding; Claude does not raise it again.

**Set aside** (Отложена): the person's answer that parks a finding until they bring it back.

**Hidden** (Скрыта): a card or batch removed from view on the page only; Claude is not told and nothing else changes. It can be brought back.
_Avoid_: removed, deleted.

**Collapsed** (Свёрнута): a card shrunk to one line (id, title, status) on the page only; nothing else changes.
